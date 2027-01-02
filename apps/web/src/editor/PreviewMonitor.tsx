import type { AgentSceneProgress, AgentSceneStill } from '@kator/contracts';
import type { ProxyPreparationStatus } from '../agent-client.js';
import {
  SmoothMediaTime,
  useDrawnTime,
  usePlaybackTime,
  type PlaybackClock,
} from './playback-clock.js';
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import type { ClipBlend, ClipFraming, OcrRegion, RationalTime } from '@kator/contracts';
import {
  framingRect,
  DEFAULT_FRAMING,
  addRationalTime,
  compareRationalTime,
  convertRationalTime,
  duckGainAt,
  fadeGainAt,
  rationalTimeToSeconds,
  secondsToRationalTime,
} from '@kator/core';
import { useI18n } from '../i18n/index.js';
import {
  AlertTriangleIcon,
  CropIcon,
  KatorMark,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  FilmIcon,
  SlidersIcon,
  StepBackIcon,
  StepForwardIcon,
  VolumeIcon,
  VolumeXIcon,
} from '../ui/icons.js';
import {
  Chip,
  ContextMenuGroup,
  ContextMenuTrigger,
  IconButton,
  Popover,
  Progress,
  Select,
  StatusBadge,
  ToggleButton,
  type SelectOption,
} from '../ui/primitives.js';
import { resumeSharedAudioContext, setMediaGain } from './AudioLevelMeter.js';
import {
  ExtraAudioLayer,
  OverlayVisualLayer,
  PLAYBACK_DRIFT_RESYNC_SEC,
  clampMediaOffset,
  mediaOffsetOf,
  playMediaWithAutoplayFallback,
  resolvePlaybackTarget,
  setPlaybackRate,
  syncPlayingAudioDrift,
  type ActivePreviewClip,
} from './PreviewLayers.js';
import {
  TemplateOverlays,
  activeTemplates,
  compositionZOrder,
  type GroupLayer,
  type TemplateImageLoader,
} from './template-overlay.js';
import { clipAtTime, flatProject, groupAround } from './group-view.js';
import { CaptionOverlay, type CaptionImageLoader } from './caption-overlay.js';
import { clipAtSource, movingRanges } from './keyframe-view.js';
import { PictureMasks } from './PictureMasks.js';
import { ShapeMasks, type ShapedPicture, type ShapeTextLoader } from './ShapeMasks.js';
import { playbackView, type ClipSound } from './playback-view.js';
import { clipAtPreviewPoint } from './preview-hit-test.js';
import { OcrRegionOverlay } from './OcrRegionOverlay.js';
import { usePreviewDragDraft } from './preview-drag-draft.js';
import { PreviewHover } from './PreviewHover.js';
import {
  PreviewTransform,
  SLOP_PX,
  dragFraming,
  type ClipEditHandlers,
} from './PreviewTransform.js';
import {
  framedPictureStyle,
  isPlaced,
  isOnPicture,
  isPlacedTitle,
  isSheet,
  ontoSheet,
  pictureRect,
  pictureSize,
  placedTitleStyle,
  rectStyle,
  shapeRect,
  turnVector,
} from './picture-layout.js';
import {
  parseProxyUrl,
  ProxyPreparationPanel,
  useProxyPreparation,
  type ProxyPreparationApi,
  type ProxyPreparationView,
} from './proxy-preparation.js';
import {
  ContactSheetCache,
  deriveContactSheetUrl,
  deriveProxyUrl,
  resolveContactSheetTile,
  tilePicture,
  type ContactSheetDescriptor,
} from './contact-sheet.js';
import { hideUntilFrame, holdFrame } from './first-frame.js';
import {
  PreviewSeekScheduler,
  teardownMediaElement,
  type SeekIntent,
} from './preview-seek-scheduler.js';
import {
  formatTimebaseLabel,
  formatTimecode,
  type MediaItemView,
  type PreviewZoomMode,
  type StageSize,
  type TimelineClipView,
  type WorkspaceProjectView,
  clipCoversTime,
  stageOf,
} from './workspace-store.js';

/** Whether an element is the picture itself, not a control or message on top of it. */
function isStageSurface({ classList }: HTMLElement): boolean {
  return [
    'kator-preview-stage',
    'kator-preview-stage__clip',
    'kator-preview-video',
    'kator-preview-layer',
  ].some((name) => classList.contains(name));
}

export interface AgentScenePreview {
  readonly progress?: AgentSceneProgress | undefined;
  readonly still?: AgentSceneStill | undefined;
}

export function SceneRenderProgress({ progress }: { readonly progress: AgentSceneProgress }) {
  const { t } = useI18n();
  return (
    <Progress
      className="kator-preview-scene-progress"
      ariaLabel={t('preview.agentRendering', { name: progress.name })}
      value={Math.floor(progress.fraction * 100)}
    />
  );
}

export interface PreviewMonitorProps {
  /** Builds and reports preview proxies. Absent in fixtures and tests, where proxies count as ready. */
  readonly proxyPreparation?: ProxyPreparationApi | undefined;
  /** Opens the setting that allows longer previews. */
  readonly onOpenPreviewStorage?: (() => void) | undefined;
  readonly project: WorkspaceProjectView | null;
  readonly playhead: RationalTime;
  readonly projectDuration: RationalTime;
  readonly isPlaying: boolean;
  readonly isScrubbing?: boolean | undefined;
  /** How fast the timeline plays (J/K/L). Negative while it runs backwards, without sound. */
  readonly playbackRate?: number | undefined;
  readonly zoom: PreviewZoomMode;
  readonly seekVersion?: number | undefined;
  readonly seekIntent?: SeekIntent | undefined;
  /** Low-spec profile (default true in Phase 0): disables speculative preload and uses metadata preload. */
  readonly lowSpecProfile?: boolean | undefined;
  readonly onTogglePlay: () => void;
  readonly onStepFrames: (frames: number) => void;
  readonly onSeekTime: (time: RationalTime) => void;
  readonly onJumpStart: () => void;
  readonly onJumpEnd: () => void;
  readonly onZoomChange: (zoom: PreviewZoomMode) => void;
  readonly onPlaybackTick?:
    /** With a project frame, and the moment it was rounded from. */
    ((time: RationalTime, seconds?: number) => void) | undefined;
  /** While playing, the playhead is read from this clock instead of `playhead`. */
  readonly playbackClock?: PlaybackClock | undefined;
  readonly onPlaybackStop?: (() => void) | undefined;
  readonly onVideoElementChange?: ((element: HTMLVideoElement | null) => void) | undefined;
  readonly onAudioElementChange?: ((element: HTMLAudioElement | null) => void) | undefined;
  readonly onMutedChange?: ((muted: boolean) => void) | undefined;
  /** Fetches template PNGs; without it templates show as pending. */
  readonly loadTemplateImage?: TemplateImageLoader | undefined;
  readonly loadCaptionImage?: CaptionImageLoader | undefined;
  readonly loadShapeText?: ShapeTextLoader | undefined;
  readonly isDraftingCaptionStyle?: boolean | undefined;
  /** The one selected clip, which can be reframed here while paused. */
  readonly selectedClipId?: string | undefined;
  readonly clipEditing?: ClipEditHandlers | undefined;
  /** What to do next while the timeline is empty, such as an Import button. */
  readonly emptyAction?: ReactNode | undefined;
  /** Clicking empty space in the preview (around the stage or on its backdrop) clears selection. */
  readonly onClearSelection?: (() => void) | undefined;
  /** Clicking a picture, title or subtitle in the preview selects its clip. */
  readonly onSelectClip?: ((clipId: string) => void) | undefined;
  /** The group whose pieces are edited. The whole film is still shown. */
  readonly openGroupId?: string | null | undefined;
  /** Double-clicking a group opens it. */
  readonly onOpenGroup?: ((groupId: string) => void) | undefined;
  readonly inspectorOpen?: boolean | undefined;
  readonly onToggleInspector?: (() => void) | undefined;
  /** Opens Subtitles, Transcript or Voice beside the preview. */
  readonly panelButtons?: ReactNode;
  readonly timelineOpen?: boolean | undefined;
  readonly onToggleTimeline?: (() => void) | undefined;
  /** Normalized OCR subtitle area shown when the Transcript tab is open. */
  readonly ocrRegion?: OcrRegion | undefined;
  readonly ocrRegionActive?: boolean | undefined;
  readonly onOcrRegionChange?: ((region: OcrRegion) => void) | undefined;
  /** True while an agent turn is actively running. */
  readonly agentBusy?: boolean | undefined;
  readonly agentScene?: AgentScenePreview | undefined;
}

const COORDINATED_START_TIMEOUT_MS = 500;

/**
 * The incoming clip's standby video starts this long before its cut, hidden and muted, so that its
 * decoder and clock are already running when it becomes the picture. A paused element takes about
 * 100 ms to present its next frame after play(), which showed as a frozen first frame at each cut.
 */
const STANDBY_PREROLL_SECONDS = 0.6;
/** Extra lead for play() start-up, so the prerolled element reaches its in point on time. */
const STANDBY_STARTUP_SECONDS = 0.1;
interface WantedFrame {
  readonly offset: number;
  readonly frameSeconds?: number | undefined;
}

/** At the cut, a prerolled standby further than this from its in point is seeked there first. */
const HANDOFF_TOLERANCE_SECONDS = 0.06;

/**
 * While playing, clips on the tracks above and the audio tracks are loaded this long before they
 * start (in seconds of watching), so they join a running picture instead of holding it up.
 */
const FOLLOWER_LOOKAHEAD_SECONDS = 2;

interface StandbyClip {
  readonly clipId: string;
  readonly url: string;
  /** The clip's in point in its media. */
  readonly offsetSeconds: number;
  readonly speed: number;
  readonly muted: boolean;
  /** Where the hidden standby waits before its preroll starts. */
  readonly prerollStartSeconds: number;
  /** Starts exactly where the active clip ends, so the cut can hand over without React. */
  readonly contiguous: boolean;
  readonly frameStyle: CSSProperties | null;
  /** The clip as its first frame shows it. */
  readonly picture: ShapedPicture;
  /** How solid the picture is at its first frame. */
  readonly opacity: number;
  readonly blend: ClipBlend | 'normal';
  /** The clip once it is on screen, over or under the active one, before that one ends. */
  readonly shown: ActivePreviewClip | null;
  readonly onError: () => void;
}

function isMediaElementReadyForStart(el: HTMLMediaElement): boolean {
  if (Boolean(el.error)) return true;
  return el.readyState >= 2 && !el.seeking;
}

function getStageMediaElements(stage: HTMLElement | null): HTMLMediaElement[] {
  if (!stage) return [];
  return Array.from(stage.querySelectorAll<HTMLMediaElement>('video, audio')).filter(
    (el) => el.dataset['previewUpcoming'] !== 'true',
  );
}

const ZOOM_SCALE: Record<Exclude<PreviewZoomMode, 'fit'>, number> = {
  '25%': 0.25,
  '50%': 0.5,
  '100%': 1,
  '200%': 2,
};

/**
 * The clips under the playhead, bottom track first. With `lookaheadSeconds`, the clips that start
 * within that time instead, each at its first frame.
 */
function findClipsOnTrackKind(
  project: WorkspaceProjectView | null,
  playhead: RationalTime,
  playheadSeconds: number,
  trackKind: 'video' | 'audio',
  sounds: ReadonlyMap<string, ClipSound>,
  lookaheadSeconds?: number,
  /** The moment keyframed settings are drawn at, which may lie between two frames. */
  drawnSeconds = playheadSeconds,
): ActivePreviewClip[] {
  if (!project) return [];
  const mediaById = new Map(project.media.map((item) => [item.id, item]));
  const trackOrder = new Map<string, number>();
  const trackById = new Map<string, (typeof project.tracks)[number]>();
  project.tracks.forEach((track, index) => {
    if (track.kind === trackKind) {
      trackOrder.set(track.id, index);
      trackById.set(track.id, track);
    }
  });
  // Template clips are drawn by the template layer, never played as media, and groups are neither.
  const matchingClips = project.clips
    .map((clip, clipIndex) => ({ clip, clipIndex, trackIdx: trackOrder.get(clip.trackId) }))
    .filter(
      (entry): entry is { clip: TimelineClipView; clipIndex: number; trackIdx: number } =>
        entry.trackIdx !== undefined && !isSheet(entry.clip),
    )
    .sort((a, b) => a.trackIdx - b.trackIdx || a.clipIndex - b.clipIndex);

  const active: ActivePreviewClip[] = [];
  for (const { clip } of matchingClips) {
    const startSec = rationalTimeToSeconds(clip.startTime);
    if (lookaheadSeconds === undefined) {
      if (!clipCoversTime(clip, playhead)) continue;
    } else if (
      clip.missing ||
      compareRationalTime(clip.startTime, playhead) <= 0 ||
      startSec - playheadSeconds > lookaheadSeconds
    ) {
      continue;
    }
    const durSec = rationalTimeToSeconds(clip.durationTime);
    const track = trackById.get(clip.trackId);
    const offsetSeconds = Math.max(0, playheadSeconds - startSec);
    const sourceInSeconds = clip.sourceIn ? rationalTimeToSeconds(clip.sourceIn) : 0;
    const speed = clip.speed ?? 1;
    const sound = sounds.get(clip.id);
    active.push({
      clip: clipAtSource(
        clip,
        (sourceInSeconds + Math.max(0, drawnSeconds - startSec) * speed) * 1000,
        sound ? sound.keyframes : clip.keyframes,
      ),
      media: mediaById.get(clip.mediaId),
      offsetSeconds,
      startSeconds: startSec,
      durationSeconds: durSec,
      sourceInSeconds,
      speed,
      trackHidden: Boolean(track?.hidden),
      trackMuted: sound?.muted ?? Boolean(track?.muted),
      soundTrackId: sound?.trackId ?? clip.trackId,
    });
  }
  return active;
}

const PREPARING_NOTICE_DELAY_MS = 800;

export function resolveRawClipPreviewUrl(
  media: MediaItemView | undefined,
  missing: boolean | undefined,
  lowSpecProfile: boolean,
  failedProxyUrls: ReadonlySet<string>,
): {
  originalUrl: string | undefined;
  candidateProxyUrl: string | undefined;
  previewUrl: string | undefined;
  usingProxy: boolean;
} {
  const originalUrl = !missing ? media?.previewUrl : undefined;
  // A Matroska preview URL already is the proxy and there is nothing to fall back to: the file
  // itself is never played (ADR-M1-02), so a failure is shown instead of retried with it.
  const candidateProxyUrl =
    lowSpecProfile &&
    media?.kind === 'video' &&
    media.container !== 'matroska' &&
    !media.transparent
      ? deriveProxyUrl(originalUrl)
      : undefined;
  const usingProxy = Boolean(candidateProxyUrl && !failedProxyUrls.has(candidateProxyUrl));
  return {
    originalUrl,
    candidateProxyUrl,
    previewUrl: usingProxy ? candidateProxyUrl : originalUrl,
    usingProxy,
  };
}

/**
 * Most footage, in seconds, to prepare before it is on screen. The standard preview storage is
 * 512 MiB and a proxy takes about 332 kB for each second of source, so this stays well inside it:
 * preparing more would push out the previews made just before.
 */
const PREPARE_AHEAD_SECONDS = 20 * 60;

/** Previews of the timeline's other videos, in timeline order, that fit in the preview storage. */
export function previewsToPrepareAhead(
  project: WorkspaceProjectView | null,
  lowSpecProfile: boolean,
  failedProxyUrls: ReadonlySet<string>,
): string[] {
  if (!project) return [];
  const starts = new Map<string, number>();
  for (const clip of project.clips) {
    if (clip.missing) continue;
    const start = rationalTimeToSeconds(clip.startTime);
    starts.set(clip.mediaId, Math.min(start, starts.get(clip.mediaId) ?? start));
  }
  const videos = project.media
    .filter((media) => media.kind === 'video' && starts.has(media.id))
    .sort((a, b) => starts.get(a.id)! - starts.get(b.id)!);
  const seconds = videos.reduce((sum, media) => sum + media.durationSeconds, 0);
  if (seconds > PREPARE_AHEAD_SECONDS) return [];
  return videos.flatMap((media) => {
    const url = resolveRawClipPreviewUrl(media, false, lowSpecProfile, failedProxyUrls).previewUrl;
    return url ? [url] : [];
  });
}

/**
 * The preview URL a clip plays now. A proxy URL is held back until the server reports that proxy
 * ready, so a video element never waits on a build; `pendingProxyUrl` names the one being awaited.
 */
export function resolveClipPreviewUrl(
  media: MediaItemView | undefined,
  missing: boolean | undefined,
  lowSpecProfile: boolean,
  failedProxyUrls: ReadonlySet<string>,
  proxies: Pick<ProxyPreparationView, 'isReady'>,
): ReturnType<typeof resolveRawClipPreviewUrl> & { pendingProxyUrl: string | undefined } {
  const raw = resolveRawClipPreviewUrl(media, missing, lowSpecProfile, failedProxyUrls);
  if (raw.previewUrl && !proxies.isReady(raw.previewUrl)) {
    return { ...raw, previewUrl: undefined, pendingProxyUrl: raw.previewUrl };
  }
  return { ...raw, pendingProxyUrl: undefined };
}

/**
 * Says that a clip's picture is being prepared. A clip's first preview makes a small copy of the
 * source, which takes a while for a full episode; without this the monitor is simply black.
 * Quick loads never show it.
 */
function PreparingNotice() {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), PREPARING_NOTICE_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="kator-preview-preparing" role="status">
      {shown ? (
        <span className="kator-preview-preparing__text">
          <strong>{t('preview.preparingPreview')}</strong>
          <span>{t('preview.preparingSub')}</span>
        </span>
      ) : null}
    </div>
  );
}

/** The picture in one tile of a contact sheet stretched over its box, in percentages. */
function sheetTilePosition(
  tile: ReturnType<typeof resolveContactSheetTile>,
  source: StageSize | null,
): CSSProperties {
  const part = tilePicture(tile, source);
  const spanX = tile.sheetWidth - part.width;
  const spanY = tile.sheetHeight - part.height;
  return {
    backgroundSize: `${String((tile.sheetWidth / part.width) * 100)}% ${String((tile.sheetHeight / part.height) * 100)}%`,
    backgroundPosition: `${String(spanX > 0 ? ((tile.offsetX + part.x) / spanX) * 100 : 0)}% ${String(spanY > 0 ? ((tile.offsetY + part.y) / spanY) * 100 : 0)}%`,
    backgroundRepeat: 'no-repeat',
  };
}

/** Memoized, with the controls below: the monitor redraws on every playback frame. */
const ZoomSelect = memo(Select<PreviewZoomMode>);

const SafeZoneToggle = memo(function SafeZoneToggle({
  on,
  portrait,
  onChange,
}: {
  readonly on: boolean;
  readonly portrait: boolean;
  readonly onChange: (update: (on: boolean) => boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <ToggleButton
      size="sm"
      variant="ghost"
      pressed={on}
      aria-label={t('preview.toggleSafeZonesAria')}
      title={portrait ? t('preview.safeZonesPortrait') : t('preview.safeZonesLandscape')}
      onClick={() => onChange((current) => !current)}
    >
      <CropIcon size={16} />
      {t('preview.safeButton')}
    </ToggleButton>
  );
});

type TransportActions = Pick<
  PreviewMonitorProps,
  'onTogglePlay' | 'onStepFrames' | 'onJumpStart' | 'onJumpEnd'
>;

const TransportButtons = memo(function TransportButtons({
  disabled,
  isPlaying,
  actions,
}: {
  readonly disabled: boolean;
  readonly isPlaying: boolean;
  readonly actions: TransportActions;
}) {
  const { t } = useI18n();
  return (
    <div className="kator-preview-transport__group">
      <IconButton
        size="md"
        variant="ghost"
        disabled={disabled}
        aria-label={t('preview.jumpStartAria')}
        title={t('preview.jumpStartTitle')}
        onClick={actions.onJumpStart}
      >
        <SkipBackIcon size={16} />
      </IconButton>
      <IconButton
        size="md"
        variant="ghost"
        disabled={disabled}
        aria-label={t('preview.stepBackAria')}
        title={t('preview.stepBackTitle')}
        onClick={() => actions.onStepFrames(-1)}
      >
        <StepBackIcon size={16} />
      </IconButton>
      <IconButton
        size="md"
        variant="secondary"
        className="kator-preview-play"
        disabled={disabled}
        aria-label={isPlaying ? t('preview.pauseAria') : t('preview.playAria')}
        aria-pressed={isPlaying}
        title={isPlaying ? t('preview.pauseTitle') : t('preview.playTitle')}
        onClick={actions.onTogglePlay}
      >
        {isPlaying ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
      </IconButton>
      <IconButton
        size="md"
        variant="ghost"
        disabled={disabled}
        aria-label={t('preview.stepForwardAria')}
        title={t('preview.stepForwardTitle')}
        onClick={() => actions.onStepFrames(1)}
      >
        <StepForwardIcon size={16} />
      </IconButton>
      <IconButton
        size="md"
        variant="ghost"
        disabled={disabled}
        aria-label={t('preview.jumpEndAria')}
        title={t('preview.jumpEndTitle')}
        onClick={actions.onJumpEnd}
      >
        <SkipForwardIcon size={16} />
      </IconButton>
    </div>
  );
});

const MuteButton = memo(function MuteButton({
  muted,
  volume,
  disabled,
  onMutedChange,
  onVolumeChange,
}: {
  readonly muted: boolean;
  readonly volume: number;
  readonly disabled: boolean;
  readonly onMutedChange: (update: (muted: boolean) => boolean) => void;
  readonly onVolumeChange: (volume: number) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const effectiveVolume = muted ? 0 : Math.round(volume * 100);
  const toggleMute = () => {
    if (muted || volume === 0) {
      if (volume === 0) onVolumeChange(1);
      onMutedChange(() => false);
    } else {
      onMutedChange(() => true);
    }
  };
  return (
    <div className="kator-preview-volume">
      <Popover
        open={open}
        onOpenChange={setOpen}
        openOnHover
        onTriggerClick={toggleMute}
        side="top"
        align="center"
        width={34}
        triggerVariant="ghost"
        triggerSize="sm"
        triggerClassName="kator-btn--icon"
        triggerDisabled={disabled}
        triggerAriaLabel={
          muted || effectiveVolume === 0 ? t('preview.unmuteAudio') : t('preview.muteAudio')
        }
        triggerTitle={
          muted || effectiveVolume === 0 ? t('preview.unmuteAudio') : t('preview.muteAudio')
        }
        triggerLabel={
          muted || effectiveVolume === 0 ? <VolumeXIcon size={16} /> : <VolumeIcon size={16} />
        }
        ariaLabel={t('preview.volumeAria')}
        className="kator-preview-volume__popover"
      >
        <div className="kator-preview-volume__body">
          <span className="kator-preview-volume__value kator-num">{effectiveVolume}%</span>
          <input
            type="range"
            className="kator-preview-volume__slider"
            aria-label={t('preview.volumeAria')}
            aria-valuetext={`${String(effectiveVolume)}%`}
            title={t('preview.volumeTitle', { volume: effectiveVolume })}
            min={0}
            max={100}
            step={1}
            disabled={disabled}
            value={effectiveVolume}
            style={
              {
                '--kator-slider-pct': `${String(effectiveVolume)}%`,
              } as CSSProperties
            }
            onChange={(event) => {
              const next = Number(event.target.value) / 100;
              onVolumeChange(next);
              onMutedChange(() => next <= 0);
            }}
          />
        </div>
      </Popover>
    </div>
  );
});

/** Neutral-surround preview monitor with playable video, scrub bar, transport controls, and rational timecode. */
export function PreviewMonitor({
  proxyPreparation,
  onOpenPreviewStorage,
  agentBusy = false,
  agentScene,
  project: savedProject,
  playhead: committedPlayhead,
  playbackClock,
  projectDuration,
  isPlaying,
  isScrubbing = false,
  playbackRate: shuttleRate = 1,
  zoom,
  seekVersion = 0,
  seekIntent = 'commit',
  lowSpecProfile = true,
  onTogglePlay,
  onStepFrames,
  onSeekTime,
  onJumpStart,
  onJumpEnd,
  onZoomChange,
  onPlaybackTick,
  onPlaybackStop,
  onVideoElementChange,
  onAudioElementChange,
  onMutedChange,
  loadTemplateImage,
  loadCaptionImage,
  loadShapeText,
  isDraftingCaptionStyle,
  selectedClipId,
  clipEditing: editorClipEditing,
  emptyAction,
  onClearSelection,
  onSelectClip,
  inspectorOpen,
  onToggleInspector,
  panelButtons,
  timelineOpen,
  onToggleTimeline,
  ocrRegion,
  ocrRegionActive = false,
  onOcrRegionChange,
  openGroupId = null,
  onOpenGroup,
}: PreviewMonitorProps) {
  // Running backwards is a series of seeks made by the editor, so the media itself is paused.
  const playbackRate = shuttleRate > 0 ? shuttleRate : 1;
  const playhead = usePlaybackTime(playbackClock, committedPlayhead, isPlaying || isScrubbing);
  const { project: editedProject, editing: clipEditing } = usePreviewDragDraft(
    savedProject,
    editorClipEditing,
  );
  const { project, sounds } = useMemo(
    () => playbackView(editedProject && flatProject(editedProject)),
    [editedProject],
  );
  // Which clips are shown goes by project frames; what keyframes move is drawn between them too.
  const moving = useMemo(() => movingRanges(project), [project]);
  const drawnTime = useDrawnTime(playbackClock, playhead, isPlaying, moving);
  const { t } = useI18n();
  const zoomOptions: readonly SelectOption<PreviewZoomMode>[] = [
    { value: 'fit', label: t('preview.zoomFit') },
    { value: '25%', label: '25%' },
    { value: '50%', label: '50%' },
    { value: '100%', label: t('preview.zoomActualSize') },
    { value: '200%', label: '200%' },
  ];
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoSlotRefs = useRef<[HTMLVideoElement | null, HTMLVideoElement | null]>([null, null]);
  const activeSlotRef = useRef<0 | 1>(0);
  const preparedSlotRef = useRef<{ readonly clipId: string; readonly slot: 0 | 1 } | null>(null);
  const setVideoSlot0 = useCallback((element: HTMLVideoElement | null) => {
    videoSlotRefs.current[0] = element;
  }, []);
  const setVideoSlot1 = useCallback((element: HTMLVideoElement | null) => {
    videoSlotRefs.current[1] = element;
  }, []);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const startGenerationRef = useRef(0);
  const lastSeekVersionRef = useRef(seekVersion);
  const lastAudioSeekVersionRef = useRef(seekVersion);
  const lastVideoPlayingRef = useRef(isPlaying);
  const lastAudioPlayingRef = useRef(isPlaying);
  const seekSchedulerRef = useRef<PreviewSeekScheduler | null>(null);
  if (seekSchedulerRef.current === null) {
    seekSchedulerRef.current = new PreviewSeekScheduler();
  }
  const seekScheduler = seekSchedulerRef.current;
  const contactSheetCacheRef = useRef<ContactSheetCache | null>(null);
  if (contactSheetCacheRef.current === null) {
    contactSheetCacheRef.current = new ContactSheetCache(8);
  }
  const contactSheetCache = contactSheetCacheRef.current;
  const [muted, setMuted] = useState(false);
  const [monitorVolume, setMonitorVolume] = useState(1);
  const [showSafeZones, setShowSafeZones] = useState(false);
  // The source URL that last failed to load. A new URL (for example a fresh grant) clears it.
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null);
  // Track proxy URLs that failed (e.g. unsupported VFR or 503) so we fall back cleanly to original.
  const [failedProxyUrls, setFailedProxyUrls] = useState<ReadonlySet<string>>(() => new Set());
  const [activeContactSheet, setActiveContactSheet] = useState<ContactSheetDescriptor | null>(null);
  const [loadedSheetUrls, setLoadedSheetUrls] = useState<ReadonlySet<string>>(() => new Set());
  const [awaitingCommittedFrame, setAwaitingCommittedFrame] = useState(false);
  const [primaryBuffering, setPrimaryBuffering] = useState(false);
  // The last video URL that showed a frame. Until it matches, the picture is still on its way.
  const [loadedVideoUrl, setLoadedVideoUrl] = useState<string | undefined>(undefined);
  const [coordinatedStartReady, setCoordinatedStartReady] = useState(false);
  const lastAudioResyncMsRef = useRef(-Infinity);
  const latestSeekVersionRef = useRef(seekVersion);
  latestSeekVersionRef.current = seekVersion;
  const lastScrubOverlayRef = useRef<{
    readonly tile: ReturnType<typeof resolveContactSheetTile>;
    readonly sheet: ContactSheetDescriptor;
    /** The size of the video itself; null when it is not known. */
    readonly source: StageSize | null;
    readonly place: CSSProperties;
  } | null>(null);
  const stableVideoUrlRef = useRef<string | undefined>(undefined);
  const commitClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reset bounded failed-proxy cache and contact-sheet cache when switching projects.
  const currentProjectId = project?.projectId ?? null;
  useEffect(() => {
    setFailedProxyUrls(new Set());
    setLoadedSheetUrls(new Set());
    contactSheetCache.clear();
    setActiveContactSheet(null);
    setAwaitingCommittedFrame(false);
    lastScrubOverlayRef.current = null;
    stableVideoUrlRef.current = undefined;
  }, [currentProjectId, contactSheetCache]);
  const latestActionsRef = useRef<TransportActions | null>(null);
  latestActionsRef.current = { onTogglePlay, onStepFrames, onJumpStart, onJumpEnd };
  // The same four callbacks throughout, always calling the latest ones.
  const [transportActions] = useState<TransportActions>(() => ({
    onTogglePlay: () => latestActionsRef.current?.onTogglePlay(),
    onStepFrames: (frames) => latestActionsRef.current?.onStepFrames(frames),
    onJumpStart: () => latestActionsRef.current?.onJumpStart(),
    onJumpEnd: () => latestActionsRef.current?.onJumpEnd(),
  }));
  const timecode = formatTimecode(playhead);
  const durationTimecode = formatTimecode(projectDuration);
  const playheadSeconds = Math.max(0, rationalTimeToSeconds(playhead));
  const durationSeconds = Math.max(0, rationalTimeToSeconds(projectDuration));
  const stage = stageOf(project);
  const fpsNumerator = project?.fpsNumerator ?? 30000;
  const fpsDenominator = project?.fpsDenominator ?? 1001;
  const frameStep = fpsDenominator / fpsNumerator;
  const fpsLabel = project
    ? formatTimebaseLabel(project.fpsNumerator, project.fpsDenominator)
    : 'No timebase';

  const activeVisualClips = findClipsOnTrackKind(
    project,
    playhead,
    playheadSeconds,
    'video',
    sounds,
    undefined,
    rationalTimeToSeconds(drawnTime),
  );
  const zOrder = project ? compositionZOrder(project, playhead) : undefined;
  // A piece of a group that is placed as one picture is drawn into that, never as the main one.
  const isBoxed = (item: ActivePreviewClip) => Boolean(item.clip.piece?.boxed);
  // Keep the currently playing primary clip stable across alternating-track transitions (e.g. V2
  // overlapping an incoming V1 clip) so its decoder is never torn down and remounted mid-clip.
  const stickyPrimaryClipIdRef = useRef<string | null>(null);
  const active =
    (stickyPrimaryClipIdRef.current
      ? activeVisualClips.find(
          (item) => item.clip.id === stickyPrimaryClipIdRef.current && !isBoxed(item),
        )
      : undefined) ??
    activeVisualClips.find((item) => !isBoxed(item)) ??
    null;
  stickyPrimaryClipIdRef.current = active?.clip.id ?? null;
  const primaryZIndex = active ? (zOrder?.get(active.clip.id) ?? 0) : 0;
  const extraVisualClips = activeVisualClips.filter((item) => item !== active);
  const activeAudioClips = findClipsOnTrackKind(
    project,
    playhead,
    playheadSeconds,
    'audio',
    sounds,
  );
  // Clips about to join the running picture. Only those that will be followers: a clip on the
  // picture's own track has the standby slot, and one below it becomes the picture itself.
  const lookahead = FOLLOWER_LOOKAHEAD_SECONDS * playbackRate;
  const trackIndex = (item: ActivePreviewClip) =>
    project?.tracks.findIndex((track) => track.id === item.clip.trackId) ?? -1;
  const upcomingVisualClips = isPlaying
    ? findClipsOnTrackKind(project, playhead, playheadSeconds, 'video', sounds, lookahead).filter(
        (item) => isBoxed(item) || (active !== null && item.clip.trackId !== active.clip.trackId),
      )
    : [];
  const upcomingAudioClips = isPlaying
    ? findClipsOnTrackKind(project, playhead, playheadSeconds, 'audio', sounds, lookahead)
    : [];
  // The next clip to play from the main audio element: the first to start on its track or below.
  const mainAudio = activeAudioClips[0];
  const nextMainAudio = upcomingAudioClips
    .filter((item) => !mainAudio || trackIndex(item) <= trackIndex(mainAudio))
    .reduce<ActivePreviewClip | null>(
      (first, item) => (first && first.startSeconds <= item.startSeconds ? first : item),
      null,
    );
  const audioLeader = mainAudio ?? nextMainAudio;
  const upcomingExtraAudioClips = audioLeader
    ? upcomingAudioClips.filter((item) => trackIndex(item) > trackIndex(audioLeader))
    : [];
  // Always by track, then start: a clip that starts must not change the order, because moving a
  // playing element in the document pauses it.
  const inFixedOrder = (now: ActivePreviewClip[], soon: ActivePreviewClip[]) =>
    [
      ...now.map((item) => ({ item, upcoming: false })),
      ...soon.map((item) => ({ item, upcoming: true })),
    ].sort(
      (a, b) =>
        trackIndex(a.item) - trackIndex(b.item) || a.item.startSeconds - b.item.startSeconds,
    );
  // Proxies are built in the background: ask for the ones the visible and
  // upcoming clips need, and hold their video elements back until the server says each is ready.
  const wantedClips = [
    resolveRawClipPreviewUrl(active?.media, active?.clip.missing, lowSpecProfile, failedProxyUrls),
    ...[...extraVisualClips, ...upcomingVisualClips].map((layer) =>
      layer.clip.missing || layer.media?.kind !== 'video'
        ? undefined
        : resolveRawClipPreviewUrl(
            layer.media,
            layer.clip.missing,
            lowSpecProfile,
            failedProxyUrls,
          ),
    ),
    // The separated sound of a video plays from the same preview file as its picture.
    ...[...activeAudioClips, ...upcomingAudioClips].map((layer) =>
      layer.clip.missing || layer.media?.kind !== 'video'
        ? undefined
        : resolveRawClipPreviewUrl(
            layer.media,
            layer.clip.missing,
            lowSpecProfile,
            failedProxyUrls,
          ),
    ),
  ];
  const proxyUrlsWanted = wantedClips.map((wanted) => wanted?.previewUrl);
  const proxyUrlsAhead = useMemo(
    () => previewsToPrepareAhead(project, lowSpecProfile, failedProxyUrls),
    [project, lowSpecProfile, failedProxyUrls],
  );
  const proxies = useProxyPreparation(
    proxyUrlsWanted,
    proxyPreparation,
    proxyUrlsAhead,
    isScrubbing || seekIntent === 'scrub',
  );
  // A non-Matroska proxy the server could not build (for example variable frame rate) falls back
  // to the original, as a failed proxy request always did. A person's own Stop does not.
  const failedProxyKey = wantedClips
    .flatMap((wanted) =>
      wanted?.usingProxy && wanted.candidateProxyUrl ? [wanted.candidateProxyUrl] : [],
    )
    .filter((url) => proxies.statusOf(url)?.state === 'failed')
    .join('\n');
  useEffect(() => {
    if (!failedProxyKey) return;
    setFailedProxyUrls((prev) => {
      const next = new Set(prev);
      for (const url of failedProxyKey.split('\n')) {
        if (next.has(url)) continue;
        if (next.size >= 64) {
          const oldest = next.values().next().value;
          if (oldest !== undefined) next.delete(oldest);
        }
        next.add(url);
      }
      return next;
    });
  }, [failedProxyKey]);
  const {
    originalUrl: activeOriginalUrl,
    candidateProxyUrl,
    previewUrl: activePreviewUrl,
    usingProxy,
    pendingProxyUrl: activePendingProxyUrl,
  } = resolveClipPreviewUrl(
    active?.media,
    active?.clip.missing,
    lowSpecProfile,
    failedProxyUrls,
    proxies,
  );
  const mediaFailed = Boolean(activePreviewUrl && failedPreviewUrl === activePreviewUrl);
  const isVideoClip = Boolean(activePreviewUrl && !mediaFailed && active?.media?.kind === 'video');
  const activeClipStartSec = active?.startSeconds ?? 0;
  const activeClipDurSec = active?.durationSeconds ?? 0;
  const activeSourceInSec = active?.sourceInSeconds ?? 0;
  // Position inside the media file, not inside the clip: the media time the video element uses.
  const activeSpeed = active?.speed ?? 1;
  const activeOffset = active ? mediaOffsetOf(active) : 0;
  const activeClipId = active?.clip.id ?? null;
  // Warm only the next video when not on the low-spec profile, using the same scoped media grant.
  // On the low-spec profile (Gate 6 / PERF-02), speculative next-clip preloading is disabled.
  const nextVideoUrl = lowSpecProfile
    ? undefined
    : project?.clips
        .filter((clip) => {
          const track = project.tracks.find((item) => item.id === clip.trackId);
          return (
            track?.kind === 'video' &&
            !clip.missing &&
            rationalTimeToSeconds(clip.startTime) > activeClipStartSec
          );
        })
        .sort((a, b) => rationalTimeToSeconds(a.startTime) - rationalTimeToSeconds(b.startTime))
        .map((clip) => project.media.find((media) => media.id === clip.mediaId))
        .find(
          (media) =>
            media?.kind === 'video' &&
            media.previewUrl !== activePreviewUrl &&
            // A proxy is only requested for a clip that is on screen, never warmed ahead.
            !parseProxyUrl(media.previewUrl),
        )?.previewUrl;

  const pictureHidden = Boolean(active?.trackHidden);
  const videoMuted = muted || Boolean(active?.trackMuted);

  const activeAudio = activeAudioClips[0] ?? null;
  const extraAudioClips = activeAudioClips.slice(1);
  const audioMuted = muted || Boolean(activeAudio?.trackMuted);
  const audioUrlOf = (item: ActivePreviewClip | null): string | undefined =>
    item && item.media?.kind !== 'image'
      ? resolveClipPreviewUrl(
          item.media,
          item.clip.missing,
          lowSpecProfile,
          failedProxyUrls,
          proxies,
        ).previewUrl
      : undefined;
  const activeAudioUrl = audioUrlOf(activeAudio);
  const isAudioClip = Boolean(activeAudioUrl && failedPreviewUrl !== activeAudioUrl);
  // The next main audio gets its own element, which becomes the main one when it starts (they are
  // keyed by address). A clip of the file already playing keeps that element instead.
  const nextAudioUrl = audioUrlOf(nextMainAudio);
  const audioCue =
    nextMainAudio && nextAudioUrl && !(isAudioClip && nextAudioUrl === activeAudioUrl)
      ? { url: nextAudioUrl, offsetSeconds: nextMainAudio.sourceInSeconds }
      : null;
  const activeAudioSpeed = activeAudio?.speed ?? 1;
  const activeAudioRate = activeAudioSpeed * playbackRate;
  const activeAudioOffset = activeAudio ? mediaOffsetOf(activeAudio) : 0;
  const activeAudioStartSeconds = activeAudio?.startSeconds ?? 0;
  const activeAudioDurationSeconds = activeAudio?.durationSeconds ?? 0;
  const activeAudioSourceInSeconds = activeAudio?.sourceInSeconds ?? 0;
  const activeAudioId = activeAudio?.clip.id ?? null;
  const transportDisabled = !project || durationSeconds <= 0;

  // Double-buffer the primary video: while playing, the next clip to become primary (whether
  // overlapping from an adjacent transition track like V1<->V2 or following on any picture track)
  // is loaded and pre-seeked in the other slot so transitions hand off without a seek stall.
  const nextPrimaryVideoClip = (() => {
    if (!project || !active || !isVideoClip) return null;
    const mediaById = new Map(project.media.map((item) => [item.id, item]));
    const hiddenTracks = new Set(
      project.tracks.filter((track) => track.hidden).map((track) => track.id),
    );
    const activeEnd = active.startSeconds + active.durationSeconds;
    const candidates = project.clips.filter(
      (clip) =>
        clip.id !== active.clip.id &&
        !hiddenTracks.has(clip.trackId) &&
        !clip.piece?.boxed &&
        !isSheet(clip) &&
        !clip.missing &&
        mediaById.get(clip.mediaId)?.kind === 'video',
    );
    // Prefer a clip already overlapping the end of `active` (e.g. a V1<->V2 transition partner).
    const overlapping = candidates
      .filter((clip) => {
        const start = rationalTimeToSeconds(clip.startTime);
        const end = start + rationalTimeToSeconds(clip.durationTime);
        return start <= activeEnd + 1e-6 && end > activeEnd + 1e-6;
      })
      .sort(
        (a, b) =>
          rationalTimeToSeconds(a.startTime) - rationalTimeToSeconds(b.startTime) ||
          a.id.localeCompare(b.id),
      );
    if (overlapping[0]) return overlapping[0];
    const following = candidates
      .filter((clip) => rationalTimeToSeconds(clip.startTime) >= activeEnd - 1e-6)
      .sort(
        (a, b) =>
          rationalTimeToSeconds(a.startTime) - rationalTimeToSeconds(b.startTime) ||
          a.id.localeCompare(b.id),
      );
    return following[0] ?? null;
  })();
  const preparedSlot = preparedSlotRef.current;
  let activeSlot: 0 | 1 = activeSlotRef.current;
  if (isPlaying && preparedSlot && preparedSlot.clipId === activeClipId) {
    activeSlot = preparedSlot.slot;
    activeSlotRef.current = activeSlot;
  }
  const standbySlot: 0 | 1 = activeSlot === 0 ? 1 : 0;
  let standbyInfo: StandbyClip | null = null;
  // A next clip that overlaps the active one plays in the standby slot from its own start, so that
  // one video shows it all through and nothing changes hands at the cut. Not when it was already on
  // screen in a layer: then it stays there. A pause keeps it, and a seek starts over.
  const joinedRef = useRef<{ clipId: string; seekVersion: number } | null>(null);
  const shownNext = extraVisualClips.find((item) => item.clip.id === nextPrimaryVideoClip?.id);
  const alreadyJoined =
    joinedRef.current?.clipId === nextPrimaryVideoClip?.id &&
    joinedRef.current?.seekVersion === seekVersion;
  const nextOverlaps =
    active !== null &&
    nextPrimaryVideoClip !== null &&
    rationalTimeToSeconds(nextPrimaryVideoClip.startTime) <
      active.startSeconds + active.durationSeconds - 1e-6;
  const joins = nextOverlaps && (shownNext ? alreadyJoined : isPlaying);
  if ((isPlaying || (joins && shownNext)) && isVideoClip && active && nextPrimaryVideoClip) {
    const nextClip = nextPrimaryVideoClip;
    {
      const nextMedia = project?.media.find((item) => item.id === nextClip.mediaId);
      const resolved = resolveClipPreviewUrl(
        nextMedia,
        nextClip.missing,
        lowSpecProfile,
        failedProxyUrls,
        proxies,
      );
      if (resolved.previewUrl && !resolved.pendingProxyUrl) {
        const speed = nextClip.speed ?? 1;
        const activeEnd = active.startSeconds + active.durationSeconds;
        const nextStart = rationalTimeToSeconds(nextClip.startTime);
        const overlapIntoNext = Math.max(0, activeEnd - nextStart);
        const sourceInSec = nextClip.sourceIn ? rationalTimeToSeconds(nextClip.sourceIn) : 0;
        const offsetSeconds = sourceInSec + overlapIntoNext * speed;
        // Overlapping transition partners (gapSeconds < 0) and sub-frame cuts both hand off
        // directly at activeEnd with zero black gap.
        const gapSeconds = nextStart - activeEnd;
        const contiguous = gapSeconds < frameStep + 1e-6;
        const firstFrame = clipAtSource(nextClip, offsetSeconds * 1000);
        standbyInfo = {
          clipId: nextClip.id,
          url: resolved.previewUrl,
          offsetSeconds,
          speed,
          muted:
            sounds.get(nextClip.id)?.muted ??
            Boolean(project?.tracks.find((track) => track.id === nextClip.trackId)?.muted),
          prerollStartSeconds: contiguous
            ? Math.max(0, (joins ? sourceInSec : offsetSeconds) - STANDBY_PREROLL_SECONDS * speed)
            : offsetSeconds,
          contiguous,
          frameStyle: framedPictureStyle(firstFrame, nextMedia, stage),
          picture: { clip: firstFrame, media: nextMedia },
          opacity:
            overlapIntoNext === 0 && nextClip.fades?.inMs
              ? 0
              : (firstFrame.look?.opacity ?? 100) / 100,
          blend: nextClip.blend ?? 'normal',
          shown: (joins && shownNext) || null,
          onError: () => handleLayerError(resolved),
        };
      }
    }
  }
  const joinedClipId = joins ? standbyInfo?.clipId : undefined;
  joinedRef.current = joinedClipId ? { clipId: joinedClipId, seekVersion } : null;
  const standbyRef = useRef<(StandbyClip & { readonly slot: 0 | 1 }) | null>(null);
  standbyRef.current = standbyInfo ? { ...standbyInfo, slot: standbySlot } : null;
  // The clip whose video was handed over at its cut by the playback loop. It is already playing at
  // the right place, so the render that follows must not seek it to the (older) React playhead.
  const handoffClipIdRef = useRef<string | null>(null);
  if (!isPlaying) handoffClipIdRef.current = null;
  const handedOff = handoffClipIdRef.current !== null && handoffClipIdRef.current === activeClipId;
  const offsetRef = useRef(activeOffset);
  offsetRef.current = activeOffset;
  const audioOffsetRef = useRef(activeAudioOffset);
  audioOffsetRef.current = activeAudioOffset;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const onPlaybackTickRef = useRef(onPlaybackTick);
  onPlaybackTickRef.current = onPlaybackTick;
  const onPlaybackStopRef = useRef(onPlaybackStop);
  onPlaybackStopRef.current = onPlaybackStop;

  // Followers read the master timeline when a drift decision runs, not when the render that
  // scheduled it was produced. A long frame otherwise leaves the target behind the master and
  // can reverse a correction; see resolvePlaybackTarget.
  const masterClockRef = useRef({
    isVideoClip: false,
    clipStartSeconds: 0,
    sourceInSeconds: 0,
    speed: 1,
    durationSeconds: 0,
  });
  masterClockRef.current = {
    isVideoClip,
    clipStartSeconds: activeClipStartSec,
    sourceInSeconds: activeSourceInSec,
    speed: activeSpeed,
    durationSeconds,
  };
  const readLiveTimelineSeconds = useCallback((): number | null => {
    const clock = masterClockRef.current;
    const video = videoRef.current;
    if (!clock.isVideoClip || !video) return null;
    if (video.paused || video.seeking || video.readyState < 2) return null;
    return Math.min(
      clock.durationSeconds,
      Math.max(
        0,
        clock.clipStartSeconds + (video.currentTime - clock.sourceInSeconds) / clock.speed,
      ),
    );
  }, []);

  useEffect(() => {
    onVideoElementChange?.(isVideoClip ? videoRef.current : null);
    return () => {
      onVideoElementChange?.(null);
    };
  }, [activePreviewUrl, isVideoClip, onVideoElementChange, activeSlot]);

  useEffect(() => {
    onAudioElementChange?.(isAudioClip ? audioRef.current : null);
    return () => {
      onAudioElementChange?.(null);
    };
  }, [activeAudioUrl, isAudioClip, onAudioElementChange]);

  /** Its fades run over the whole clip, also when its group shows only a part of it. */
  const fadeOf = (item: ActivePreviewClip, fades = item.clip.fades): number => {
    const { startTime, durationTime } = item.clip.uncut ?? item.clip;
    const elapsed = playheadSeconds - rationalTimeToSeconds(startTime);
    return fadeGainAt(fades, elapsed, rationalTimeToSeconds(durationTime));
  };
  // The same volume and ducking rule export uses, scaled by the local preview monitor volume.
  const clipGain = (item: ActivePreviewClip | null): number => {
    if (!item) return monitorVolume;
    const others = (project?.duckSpans ?? []).filter((s) => s.trackId !== item.soundTrackId);
    const gain =
      ((item.clip.volume ?? 100) / 100) *
      duckGainAt(others, playheadSeconds) *
      fadeOf(item, sounds.has(item.clip.id) ? sounds.get(item.clip.id)?.fades : item.clip.fades) *
      monitorVolume;
    return Math.max(0, gain);
  };
  /** How solid a picture is: its opacity and fades, by the rule export uses. */
  const pictureOpacity = (item: ActivePreviewClip): number =>
    ((item.clip.look?.opacity ?? 100) / 100) * fadeOf(item);
  const primaryGain = clipGain(active);
  const audioGain = clipGain(activeAudio);
  const primaryGainRef = useRef(primaryGain);
  primaryGainRef.current = primaryGain;
  useEffect(() => {
    setMediaGain(videoRef.current, primaryGain);
  }, [primaryGain, activePreviewUrl, isVideoClip, activeSlot]);
  useEffect(() => {
    setMediaGain(audioRef.current, audioGain);
  }, [audioGain, activeAudioUrl, isAudioClip]);

  const activeFrameStyle = active ? framedPictureStyle(active.clip, active.media, stage) : null;
  const activeRect =
    active && isPlaced(active.clip) ? pictureRect(active.clip, active.media, stage) : null;
  // The OCR area is normalized to the source picture, so lay its overlay over the picture rect
  // (contained or reframed) rather than the whole stage when letterboxed.
  const ocrPictureRect = active ? pictureRect(active.clip, active.media, stage) : null;
  const ocrPictureStyle = ocrPictureRect ? rectStyle(ocrPictureRect, stage) : undefined;
  // One layer for the picture and what covers it, so opacity applies to them as a whole.
  const primaryGroupStyle: CSSProperties = {
    zIndex: primaryZIndex,
    opacity: active ? pictureOpacity(active) : 1,
    mixBlendMode: active?.clip.blend ?? 'normal',
  };
  const primaryMasks =
    active && !pictureHidden ? (
      <PictureMasks clip={active.clip} media={active.media} stage={stage} zIndex={primaryZIndex} />
    ) : null;
  const activeTitles = project ? activeTemplates(project, playhead, drawnTime) : [];
  /** The groups on screen, as they are now. */
  const activeGroups = (project?.clips ?? []).flatMap((clip) =>
    project && clip.group && zOrder?.has(clip.id) ? [clipAtTime(project, clip, drawnTime)] : [],
  );
  /** The clip's picture, or its title or group, when it can be dragged now. */
  const reframable = (clipId: string | null | undefined): ShapedPicture | undefined => {
    if (!clipEditing || isPlaying || !clipId) return undefined;
    const title = activeTitles.find(({ clip }) => clip.id === clipId && !clip.locked);
    if (title) return { clip: title.clip, media: undefined };
    const group = activeGroups.find(({ id, locked }) => id === clipId && !locked);
    if (group) return { clip: group, media: undefined };
    return activeVisualClips.find(
      (item) =>
        item.clip.id === clipId &&
        !item.clip.locked &&
        !item.clip.missing &&
        !item.trackHidden &&
        // There is no picture to reframe by dragging while its preview is being prepared, and
        // the drag layer would cover the panel's buttons.
        !(activePendingProxyUrl && item.clip.id === active?.clip.id),
    );
  };
  const editable = reframable(selectedClipId);
  const editableGroup =
    project && editable ? groupAround(project, editable.clip, playhead) : undefined;

  useEffect(() => {
    onMutedChange?.(muted);
  }, [muted, onMutedChange]);

  // Nothing can drive the playhead while the active clip's media is unavailable, so stop
  // playback rather than leave the transport showing "playing" with a frozen clock.
  useEffect(() => {
    if (isPlaying && mediaFailed) onPlaybackStopRef.current?.();
  }, [isPlaying, mediaFailed]);

  function handleMediaError() {
    seekScheduler.onError();
    // A proxy reported ready may have been evicted since: ask the server again before failing.
    if (activePreviewUrl && proxies.revalidate(activePreviewUrl)) return;
    if (usingProxy && candidateProxyUrl) {
      // Controlled fallback to original media when proxy is unavailable or refused (e.g. VFR).
      setFailedProxyUrls((prev) => {
        if (prev.has(candidateProxyUrl)) return prev;
        const next = new Set(prev);
        if (next.size >= 64) {
          const oldest = next.values().next().value;
          if (oldest !== undefined) next.delete(oldest);
        }
        next.add(candidateProxyUrl);
        return next;
      });
      return;
    }
    setAwaitingCommittedFrame(false);
    if (activePreviewUrl) setFailedPreviewUrl(activePreviewUrl);
  }

  /** A video's sound falls back from its preview file to the original, as its picture does. */
  /** A layer or the prepared clip could not load its preview file: use the original instead. */
  function handleLayerError(resolved: ReturnType<typeof resolveClipPreviewUrl>) {
    const { previewUrl: failedUrl, usingProxy: isProxy, candidateProxyUrl: proxyUrl } = resolved;
    if (!failedUrl || proxies.revalidate(failedUrl)) return;
    if (!isProxy || proxyUrl !== failedUrl) return;
    setFailedProxyUrls((prev) => {
      if (prev.has(failedUrl)) return prev;
      const next = new Set(prev);
      if (next.size >= 64) {
        const oldest = next.values().next().value;
        if (oldest !== undefined) next.delete(oldest);
      }
      next.add(failedUrl);
      return next;
    });
  }
  function handleSoundError(url: string) {
    const target = parseProxyUrl(url);
    if (!target || proxies.revalidate(url)) return;
    setFailedProxyUrls((prev) => (prev.has(url) ? prev : new Set(prev).add(url)));
  }

  /** A place on the screen in stage pixels, or null while the stage has no size. */
  function stagePoint(clientX: number, clientY: number) {
    const box = stageRef.current?.getBoundingClientRect();
    return box && box.width > 0 && box.height > 0
      ? {
          x: ((clientX - box.left) / box.width) * stage.width,
          y: ((clientY - box.top) / box.height) * stage.height,
        }
      : null;
  }

  function clipAt(clientX: number, clientY: number) {
    const point = stagePoint(clientX, clientY);
    return project && point ? clipAtPreviewPoint(project, playhead, point, openGroupId) : null;
  }

  /** Selects what is drawn under a click on the stage, or clears the selection. */
  function selectAtPoint(clientX: number, clientY: number) {
    const hit = onSelectClip ? clipAt(clientX, clientY) : null;
    if (hit) onSelectClip?.(hit.id);
    else onClearSelection?.();
  }

  /** Whether a press belongs to another clip: the selected one keeps every press on itself. */
  function isOnOtherClip(clientX: number, clientY: number): boolean {
    if (!onSelectClip || !editable) return false;
    const point = stagePoint(clientX, clientY);
    const rect = pictureRect(editable.clip, editable.media, stage);
    const masked = shapeRect(editable.clip, editable.media, stage);
    if (!point || !rect || !masked) return false;
    const at = editableGroup ? ontoSheet(editableGroup, stage, point) : point;
    if (isOnPicture(editable.clip, rect, at, masked)) return false;
    return clipAt(clientX, clientY) !== null;
  }

  const cancelGrabRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelGrabRef.current?.(), []);

  /**
   * A press on a clip that has no box yet. Dragging selects the clip and moves it in one go; a
   * press without a drag is a click, and selects.
   */
  function startGrab(event: ReactPointerEvent<HTMLElement>) {
    const target = event.target;
    if (event.button !== 0 || !onSelectClip || !clipEditing || !(target instanceof HTMLElement)) {
      return;
    }
    const onHandles = target.closest('.kator-transform') !== null;
    if (!onHandles && !isStageSurface(target)) return;
    const { pointerId, clientX, clientY } = event;
    const box = stageRef.current?.getBoundingClientRect();
    const clip = reframable(clipAt(clientX, clientY)?.id)?.clip;
    if (!box || !box.width || !box.height) return;
    const around = project && clip ? groupAround(project, clip, playhead)?.framing : undefined;
    cancelGrabRef.current?.();
    let last: ClipFraming | null = null;
    let dragged = false;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      const [px, py] = [e.clientX - clientX, e.clientY - clientY];
      if (!dragged && Math.hypot(px, py) < SLOP_PX) return;
      if (!dragged) {
        dragged = true;
        if (clip) onSelectClip(clip.id);
      }
      if (!clip) return;
      const by = turnVector({ x: px, y: py }, -(around?.angle ?? 0));
      const zoom = around?.zoom ?? 1;
      last = dragFraming(
        clip.framing ?? DEFAULT_FRAMING,
        by.x / zoom / box.width,
        by.y / zoom / box.height,
      );
      clipEditing.onDraftFraming(clip.id, last);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      cancelGrabRef.current = null;
    };
    const cancel = () => {
      stop();
      if (last) clipEditing.onCancel();
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      stop();
      if (!dragged) {
        // The stage's own click selects, except through the drag layer of another clip.
        if (onHandles) selectAtPoint(clientX, clientY);
        return;
      }
      // The click that ends a drag must not select what now lies under the pointer.
      const swallow = (click: MouseEvent) => click.stopPropagation();
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, true), 0);
      if (clip && last) clipEditing.onCommitFraming(clip.id, last);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !dragged) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
    cancelGrabRef.current = cancel;
  }

  function playMediaElement(mediaEl: HTMLMediaElement) {
    playMediaWithAutoplayFallback(mediaEl, () => setMuted(true));
  }

  function advanceToNextClipOrStop() {
    if (!active) return;
    // The first timeline frame at or after the clip's exact end, so the playhead always leaves the
    // clip. Rounding to the nearest frame could land back inside a clip that ends between frames
    // (a source cut on a 1/1000 s grid), which left playback waiting for a clip change that never
    // came while the video ran on.
    const clipEnd = addRationalTime(active.clip.startTime, active.clip.durationTime);
    const next = convertRationalTime(clipEnd, fpsNumerator, fpsDenominator, 'ceil');
    if (compareRationalTime(next, projectDuration) >= 0) {
      onPlaybackTickRef.current?.(projectDuration);
      onPlaybackStopRef.current?.();
      return;
    }
    onPlaybackTickRef.current?.(next);
  }

  /**
   * Runs the hidden incoming video up to its in point: it starts playing just before the cut and its
   * rate is nudged so it arrives in step with the outgoing clip's last frame.
   */
  function prerollStandby(element: HTMLVideoElement, standby: StandbyClip, remaining: number) {
    const { speed } = standby;
    // Both in timeline seconds; the incoming file runs at its own speed.
    const lead = (standby.offsetSeconds - standby.prerollStartSeconds) / speed;
    if (lead <= 0 || element.seeking || element.readyState < 2) return;
    if (remaining > lead + STANDBY_STARTUP_SECONDS * playbackRate) {
      // Not yet due, or the playhead went back: wait at the preroll start.
      if (!element.paused) {
        element.pause();
        setPlaybackRate(element, speed * playbackRate);
        element.currentTime = standby.prerollStartSeconds;
      }
      return;
    }
    if (element.paused) {
      element.muted = !standby.shown || mutedRef.current || standby.shown.trackMuted;
      void element.play()?.catch(() => {});
      return;
    }
    const drift =
      ((element.currentTime - standby.offsetSeconds) / speed + remaining) / playbackRate;
    // On screen, small errors are left alone: a rate that keeps changing is seen and heard.
    const settled = standby.shown && Math.abs(drift) < HANDOFF_TOLERANCE_SECONDS / 2;
    const nudge = settled ? 1 : Math.min(1.5, Math.max(0.75, 1 - drift * 3));
    setPlaybackRate(element, speed * playbackRate * nudge);
  }

  /**
   * Makes the prepared standby the picture at the cut, directly on the elements, so the incoming
   * clip neither waits for a React render nor starts cold. The render that follows only confirms it.
   */
  function handOffToStandby(
    outgoing: HTMLVideoElement,
    incoming: HTMLVideoElement,
    standby: StandbyClip & { readonly slot: 0 | 1 },
  ) {
    setPlaybackRate(incoming, standby.speed * playbackRate);
    const ahead = (incoming.currentTime - standby.offsetSeconds) / standby.speed;
    // On screen already, a little ahead is no reason to stop it for a seek: the clock follows it.
    const slack = standby.shown && ahead > 0 ? 0.25 : HANDOFF_TOLERANCE_SECONDS;
    if (Math.abs(ahead) > slack) {
      try {
        incoming.currentTime = clampMediaOffset(incoming, standby.offsetSeconds);
      } catch {
        // Ignore seek errors; the render that follows realigns.
      }
    }
    incoming.muted = mutedRef.current || standby.muted;
    if (!standby.shown) {
      setMediaGain(incoming, primaryGainRef.current);
      incoming.style.zIndex = outgoing.style.zIndex;
      if (incoming.parentElement && outgoing.parentElement)
        incoming.parentElement.style.zIndex = outgoing.parentElement.style.zIndex;
    }
    incoming.style.opacity = '';
    incoming.classList.remove('kator-preview-video--standby');
    outgoing.style.opacity = '0';
    if (incoming.parentElement) {
      incoming.parentElement.style.opacity = String(standby.opacity);
      incoming.parentElement.style.mixBlendMode = standby.blend;
    }
    outgoing.pause();
    outgoing.muted = true;
    if (incoming.paused) playMediaElement(incoming);
    activeSlotRef.current = standby.slot;
    videoRef.current = incoming;
    handoffClipIdRef.current = standby.clipId;
  }

  // The standby follows the picture; the playback loop only runs it while that plays.
  const standbyShown = standbyInfo?.shown ?? null;
  const standbyGain = standbyShown ? clipGain(standbyShown) : null;
  useEffect(() => {
    if (standbyGain !== null) setMediaGain(videoSlotRefs.current[standbySlot], standbyGain);
  }, [standbyGain, standbySlot]);
  useEffect(() => {
    if (!isPlaying) videoSlotRefs.current[standbySlot]?.pause();
  }, [isPlaying, standbySlot]);

  const activeVideoFrameIntervalSeconds =
    active?.media?.kind === 'video' &&
    active.media.timebaseNumerator > 0 &&
    active.media.timebaseDenominator > 0
      ? active.media.timebaseDenominator / active.media.timebaseNumerator
      : undefined;

  function requestVideoSeek(
    video: HTMLVideoElement,
    rawOffset: number,
    intent: SeekIntent = 'commit',
  ) {
    seekScheduler.requestSeek(video, rawOffset, {
      intent,
      frameIntervalSeconds: activeVideoFrameIntervalSeconds,
    });
  }

  // Lazily load bounded contact-sheet metadata for the active video asset on low profile.
  // Keyed by activeOriginalUrl (includes projectId, assetId, and grant) and aborted on cleanup.
  // The sheet only helps scrubbing, so it is not asked for while this clip's preview proxy is still
  // on its way: on the server both share one FFmpeg slot, and a full-length source's sheet would
  // otherwise hold the picture back for minutes. A sheet already built is used at once.
  const activeMediaId = active?.media?.id;
  const activePreviewPending = Boolean(activePendingProxyUrl);
  // Played from a preview proxy: the low-spec proxy of a non-Matroska clip, or a Matroska clip,
  // whose preview address already is the proxy.
  const sheetFromProxy = usingProxy || parseProxyUrl(activeOriginalUrl) !== null;
  useEffect(() => {
    if (
      !lowSpecProfile ||
      !activeMediaId ||
      !activeOriginalUrl ||
      active?.media?.kind !== 'video'
    ) {
      setActiveContactSheet(null);
      return undefined;
    }
    const cached = contactSheetCache.get(activeOriginalUrl);
    if (cached) {
      setActiveContactSheet(cached);
      return undefined;
    }
    if (activePreviewPending) {
      setActiveContactSheet(null);
      return undefined;
    }
    const metaUrl = deriveContactSheetUrl(activeOriginalUrl, true, sheetFromProxy);
    const imageUrl = deriveContactSheetUrl(activeOriginalUrl, false, sheetFromProxy);
    if (!metaUrl || !imageUrl || typeof fetch !== 'function') {
      setActiveContactSheet(null);
      return undefined;
    }
    const ac = new AbortController();
    void fetch(metaUrl, { signal: ac.signal })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as {
          intervalSeconds?: number;
          cols?: number;
          rows?: number;
          tileWidth?: number;
          tileHeight?: number;
          frameCount?: number;
        };
      })
      .then((meta) => {
        if (
          ac.signal.aborted ||
          !meta ||
          !meta.cols ||
          !meta.rows ||
          !meta.tileWidth ||
          !meta.tileHeight
        ) {
          return;
        }
        const descriptor: ContactSheetDescriptor = {
          assetId: activeOriginalUrl,
          imageUrl,
          intervalSeconds: meta.intervalSeconds ?? 1,
          cols: meta.cols,
          rows: meta.rows,
          tileWidth: meta.tileWidth,
          tileHeight: meta.tileHeight,
          frameCount: meta.frameCount ?? meta.cols * meta.rows,
        };
        contactSheetCache.set(descriptor);
        setActiveContactSheet(descriptor);
      })
      .catch(() => {});
    return () => {
      ac.abort();
    };
  }, [
    lowSpecProfile,
    activeMediaId,
    activeOriginalUrl,
    active?.media?.kind,
    contactSheetCache,
    activePreviewPending,
    sheetFromProxy,
  ]);

  // Preload contact-sheet image so video decoding is only suppressed once the sheet is actually ready.
  useEffect(() => {
    const imageUrl = activeContactSheet?.imageUrl;
    if (!imageUrl || loadedSheetUrls.has(imageUrl) || typeof Image === 'undefined')
      return undefined;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setLoadedSheetUrls((prev) => {
        if (prev.has(imageUrl)) return prev;
        const next = new Set(prev);
        if (next.size >= 16) {
          const oldest = next.values().next().value;
          if (oldest !== undefined) next.delete(oldest);
        }
        next.add(imageUrl);
        return next;
      });
    };
    img.src = imageUrl;
    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
    };
  }, [activeContactSheet?.imageUrl, loadedSheetUrls]);

  // Read cached contact sheets synchronously so crossing clip boundaries during a scrub drag
  // never flashes `activeScrubTile = null` and tears down the mounted <video> element.
  const resolvedContactSheet =
    lowSpecProfile && activeOriginalUrl
      ? (contactSheetCache.get(activeOriginalUrl) ??
        (activeContactSheet?.assetId === activeOriginalUrl ? activeContactSheet : null))
      : null;

  const activeScrubTile =
    lowSpecProfile &&
    (isScrubbing || seekIntent === 'scrub') &&
    !isPlaying &&
    resolvedContactSheet &&
    loadedSheetUrls.has(resolvedContactSheet.imageUrl)
      ? resolveContactSheetTile(resolvedContactSheet, activeOffset)
      : null;

  if (activeScrubTile && resolvedContactSheet) {
    const source = pictureSize(active?.media);
    // With the place of its own clip: the next one may have another shape.
    lastScrubOverlayRef.current = {
      tile: activeScrubTile,
      sheet: resolvedContactSheet,
      source,
      place:
        (source && activeFrameStyle) ??
        rectStyle(
          ocrPictureRect ??
            framingRect(
              null,
              { width: activeScrubTile.tileWidth, height: activeScrubTile.tileHeight },
              stage,
            ),
          stage,
        ),
    };
  }

  // Keep the mounted video source URL stable while scrubbing with an active contact-sheet tile
  // so cross-asset dragging does not remount <video> across every clip boundary.
  if (!activeScrubTile || !stableVideoUrlRef.current) {
    stableVideoUrlRef.current = activePreviewUrl;
  }
  const mountedVideoUrl = activeScrubTile ? stableVideoUrlRef.current : activePreviewUrl;

  const slotUrls: [string | undefined, string | undefined] = [undefined, undefined];
  if (isVideoClip && mountedVideoUrl) slotUrls[activeSlot] = mountedVideoUrl;
  if (standbyInfo) slotUrls[standbySlot] = standbyInfo.url;

  useLayoutEffect(() => {
    const activeEl = videoSlotRefs.current[activeSlot] ?? null;
    videoRef.current = activeEl;
    // A standby slot that swapped into active is already decoded (readyState >= 2), so
    // onLoadedData will not fire again; mark it loaded immediately so PreparingNotice stays off.
    if (activeEl && mountedVideoUrl && activeEl.readyState >= 2) {
      setLoadedVideoUrl(mountedVideoUrl);
    }
    const other = videoSlotRefs.current[activeSlot === 0 ? 1 : 0];
    if (other) {
      other.pause();
      other.muted = true;
    }
  }, [activeSlot, activePreviewUrl, mountedVideoUrl, isVideoClip]);

  // Keep the approximate overlay visible across the scrub->commit transition until the
  // committed frame is presented (or a short safety timeout expires).
  useEffect(() => {
    // The last tile stays up until it is known whether the clip's preview has to be built.
    if (!activeScrubTile && activePreviewPending) return undefined;
    if (activeScrubTile) {
      if (commitClearTimerRef.current !== null) {
        clearTimeout(commitClearTimerRef.current);
        commitClearTimerRef.current = null;
      }
      setAwaitingCommittedFrame(true);
      return undefined;
    }
    if (awaitingCommittedFrame) {
      const video = videoRef.current;
      if (
        !video ||
        (video.getAttribute('src') === mountedVideoUrl &&
          video.dataset.firstFrame === undefined &&
          !video.seeking &&
          Math.abs(video.currentTime - clampMediaOffset(video, offsetRef.current)) <=
            Math.max(0.05, frameStep))
      ) {
        setAwaitingCommittedFrame(false);
        return undefined;
      }
      const clear = () => {
        // A video that is still loading has nothing to show yet; its wait ends by itself.
        if (videoRef.current?.dataset.firstFrame !== undefined) {
          commitClearTimerRef.current = setTimeout(clear, 50);
          return;
        }
        commitClearTimerRef.current = null;
        setAwaitingCommittedFrame(false);
      };
      commitClearTimerRef.current = setTimeout(clear, 350);
      return () => {
        if (commitClearTimerRef.current !== null) {
          clearTimeout(commitClearTimerRef.current);
          commitClearTimerRef.current = null;
        }
      };
    }
    return undefined;
  }, [activeScrubTile, awaitingCommittedFrame, frameStep, activePreviewPending]);

  const displayedScrubOverlay =
    activeScrubTile || awaitingCommittedFrame ? lastScrubOverlayRef.current : null;

  // Coordinate source generation and explicit media teardown strictly on the actual mountedVideoUrl
  // so cross-asset scrubbing with a ready contact sheet never tears down the still-mounted video.
  useEffect(() => {
    seekScheduler.setSource(mountedVideoUrl);
    return () => {
      seekScheduler.invalidate();
    };
  }, [mountedVideoUrl, seekScheduler]);

  /** Where in its source the picture of each slot is wanted. */
  const wantedFramesRef = useRef<[WantedFrame, WantedFrame]>([{ offset: 0 }, { offset: 0 }]);
  wantedFramesRef.current[activeSlot] = {
    offset: activeOffset,
    frameSeconds: activeVideoFrameIntervalSeconds,
  };
  wantedFramesRef.current[standbySlot] = { offset: standbyInfo?.prerollStartSeconds ?? 0 };
  const scrubbingRef = useRef(false);
  scrubbingRef.current = isScrubbing || seekIntent === 'scrub';

  // Going to a clip of another file empties the video, which is black until the new file has a
  // frame. The last picture stays up until then.
  const heldFrameRef = useRef<HTMLCanvasElement | null>(null);
  /** How the picture was last drawn; read while the next source is put in place. */
  const drawnPictureRef = useRef<{ style: CSSProperties | null; canHold: boolean }>({
    style: null,
    canHold: false,
  });
  function releaseHeldFrame() {
    if (heldFrameRef.current) delete heldFrameRef.current.dataset.held;
  }
  const lastVideoRef = useRef<HTMLVideoElement | null>(null);
  /** The file the frame in the canvas is of. */
  const copiedSourceRef = useRef<string | null>(null);
  function copyPicture(video: HTMLVideoElement): boolean {
    const canvas = heldFrameRef.current;
    if (!canvas || !holdFrame(video, canvas)) return false;
    copiedSourceRef.current = video.getAttribute('src');
    return true;
  }
  function holdPicture(video: HTMLVideoElement) {
    const canvas = heldFrameRef.current;
    const { style, canHold } = drawnPictureRef.current;
    // A video that never got to its frame leaves the picture held before it in place.
    if (!canvas || !canHold || video.dataset.firstFrame !== undefined) return;
    // A video that is seeking, as it mostly is in a drag, gives no frame: use its last copy.
    if (!copyPicture(video) && copiedSourceRef.current !== video.getAttribute('src')) return;
    canvas.removeAttribute('style');
    Object.assign(canvas.style, style);
    canvas.style.zIndex = video.style.zIndex;
    canvas.dataset.held = 'true';
  }
  useEffect(releaseHeldFrame, [activeSlot, currentProjectId]);

  // While the server is asked for a clip's preview there is no video at all, and the one that comes
  // after it starts empty. The last picture stays up through both, or once the wait is long enough
  // to say so, the panel does. Before paint, as the video before is already gone from the page.
  const [panelStays, setPanelStays] = useState(false);
  const currentProjectIdRef = useRef<string | null>(currentProjectId);
  const lastPanelRef = useRef<{
    projectId: string | null;
    url: string;
    label: string;
    status?: ProxyPreparationStatus;
  }>(null);
  useLayoutEffect(() => {
    currentProjectIdRef.current = currentProjectId;
    lastPanelRef.current = null;
    lastVideoRef.current = null;
    copiedSourceRef.current = null;
    drawnPictureRef.current = { style: null, canHold: false };
    setPanelStays(false);
    releaseHeldFrame();
  }, [currentProjectId]);
  useLayoutEffect(() => {
    if (!activePreviewPending) return;
    if (lastVideoRef.current) holdPicture(lastVideoRef.current);
    lastVideoRef.current = null;
    setPanelStays(true);
  }, [activePreviewPending, currentProjectId]);
  useLayoutEffect(() => {
    if (videoRef.current) lastVideoRef.current = videoRef.current;
  });

  useEffect(() => {
    const element = videoSlotRefs.current[0];
    const url = slotUrls[0];
    if (!element) return undefined;
    if (!url) {
      teardownMediaElement(element);
      return undefined;
    }
    if (element.getAttribute('src') !== url) element.src = url;
    const effectProjectId = currentProjectId;
    let replaced = false;
    const show = hideUntilFrame(
      element,
      () => wantedFramesRef.current[0].offset,
      () => wantedFramesRef.current[0].frameSeconds,
      () => scrubbingRef.current,
      () => {
        if (
          replaced ||
          activeSlotRef.current !== 0 ||
          currentProjectIdRef.current !== effectProjectId
        ) {
          return;
        }
        releaseHeldFrame();
        setPanelStays(false);
        copyPicture(element);
      },
    );
    return () => {
      replaced = true;
      if (activeSlotRef.current === 0 && currentProjectIdRef.current === effectProjectId) {
        holdPicture(element);
      }
      show();
      teardownMediaElement(element);
    };
  }, [slotUrls[0], currentProjectId]);

  useEffect(() => {
    const element = videoSlotRefs.current[1];
    const url = slotUrls[1];
    if (!element) return undefined;
    if (!url) {
      teardownMediaElement(element);
      return undefined;
    }
    if (element.getAttribute('src') !== url) element.src = url;
    const effectProjectId = currentProjectId;
    let replaced = false;
    const show = hideUntilFrame(
      element,
      () => wantedFramesRef.current[1].offset,
      () => wantedFramesRef.current[1].frameSeconds,
      () => scrubbingRef.current,
      () => {
        if (
          replaced ||
          activeSlotRef.current !== 1 ||
          currentProjectIdRef.current !== effectProjectId
        ) {
          return;
        }
        releaseHeldFrame();
        setPanelStays(false);
        copyPicture(element);
      },
    );
    return () => {
      replaced = true;
      if (activeSlotRef.current === 1 && currentProjectIdRef.current === effectProjectId) {
        holdPicture(element);
      }
      show();
      teardownMediaElement(element);
    };
  }, [slotUrls[1], currentProjectId]);

  // A photo, a gap or a file that failed has no video whose first frame would end the wait.
  useEffect(() => {
    if (isVideoClip || activePreviewPending) return;
    releaseHeldFrame();
    setPanelStays(false);
  });

  // After the effects above, so that they still read how the picture before this one was drawn.
  useEffect(() => {
    drawnPictureRef.current = {
      style: activeFrameStyle,
      // Under a contact-sheet tile the video is still at an older place.
      canHold: isVideoClip && !pictureHidden && !displayedScrubOverlay,
    };
  });

  const standbyClipId = standbyInfo?.clipId;
  const standbyOffset = standbyInfo?.prerollStartSeconds;
  const standbyUrl = standbyInfo?.url;
  const standbySpeed = (standbyInfo?.speed ?? 1) * playbackRate;
  useEffect(() => {
    if (!standbyClipId || !standbyUrl) return undefined;
    const element = videoSlotRefs.current[standbySlot];
    if (!element) return undefined;
    element.muted = true;
    setPlaybackRate(element, standbySpeed);
    const apply = () => {
      try {
        element.currentTime = clampMediaOffset(element, standbyOffset ?? 0);
      } catch {
        // Ignore seek errors before metadata is ready.
      }
    };
    if (element.readyState >= 1) {
      apply();
      return undefined;
    }
    element.addEventListener('loadedmetadata', apply, { once: true });
    return () => element.removeEventListener('loadedmetadata', apply);
  }, [standbySlot, standbyClipId, standbyOffset, standbyUrl, standbySpeed]);

  useEffect(() => {
    preparedSlotRef.current = standbyInfo
      ? { clipId: standbyInfo.clipId, slot: standbySlot }
      : null;
  }, [standbyInfo?.clipId, standbySlot]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio && activeAudioUrl && audio.getAttribute('src') !== activeAudioUrl) {
      audio.src = activeAudioUrl;
    }
    return () => {
      teardownMediaElement(audio);
    };
  }, [activeAudioUrl]);

  const audioCueRef = useRef<HTMLAudioElement | null>(null);
  const audioCueUrl = audioCue?.url;
  const audioCueOffset = audioCue?.offsetSeconds ?? 0;
  useEffect(() => {
    const element = audioCueRef.current;
    if (!element || !audioCueUrl) return undefined;
    const apply = () => {
      try {
        element.currentTime = clampMediaOffset(element, audioCueOffset);
      } catch {
        // Ignore seek errors; the clip is aligned again when it starts.
      }
    };
    if (element.readyState >= 1) apply();
    else element.addEventListener('loadedmetadata', apply, { once: true });
    return () => element.removeEventListener('loadedmetadata', apply);
  }, [audioCueUrl, audioCueOffset]);
  useEffect(() => {
    const element = audioCueRef.current;
    return () => {
      // Once the clip has started, this is the main audio element and stays loaded.
      if (element !== audioRef.current) teardownMediaElement(element);
    };
  }, [audioCueUrl]);

  const activeFollowerUrls: string[] = [];
  for (const layer of extraVisualClips) {
    if (layer.clip.missing || layer.media?.kind !== 'video') continue;
    const url = resolveClipPreviewUrl(
      layer.media,
      layer.clip.missing,
      lowSpecProfile,
      failedProxyUrls,
      proxies,
    ).previewUrl;
    if (url) {
      activeFollowerUrls.push(`v:${layer.clip.id}:${url}`);
    }
  }
  if (isAudioClip && activeAudioUrl) {
    activeFollowerUrls.push(`a0:${activeAudioId ?? ''}:${activeAudioUrl}`);
  }
  for (const audioItem of extraAudioClips) {
    const url = audioUrlOf(audioItem);
    if (url) {
      activeFollowerUrls.push(`a:${audioItem.clip.id}:${url}`);
    }
  }
  const hasActiveFollowerMedia = activeFollowerUrls.length > 0;
  const activeFollowerMembershipKey = activeFollowerUrls.join('|');
  const requiresCoordinatedStart = isPlaying && isVideoClip && hasActiveFollowerMedia;
  const masterPlaying = isPlaying && (!requiresCoordinatedStart || coordinatedStartReady);

  // A cut handed over by the playback loop keeps the followers running: the incoming video is
  // already playing in step, so it is not a new coordinated start.
  const coordinatedMasterKeyRef = useRef(activePreviewUrl);
  if (!handedOff) coordinatedMasterKeyRef.current = activePreviewUrl;
  const coordinatedMasterKey = coordinatedMasterKeyRef.current;
  // Clips that start or end while playing join or leave a running picture, and drift correction
  // brings them into step. Starting over for them would pause the picture and all other sound at
  // every such edge. Only a seek that changes the set of clips starts them together again.
  const followerSeekRef = useRef({
    seekVersion,
    membership: activeFollowerMembershipKey,
    start: 0,
  });
  const followerSeek = followerSeekRef.current;
  if (
    followerSeek.seekVersion !== seekVersion ||
    followerSeek.membership !== activeFollowerMembershipKey
  ) {
    followerSeekRef.current = {
      seekVersion,
      membership: activeFollowerMembershipKey,
      start:
        followerSeek.seekVersion !== seekVersion &&
        followerSeek.membership !== activeFollowerMembershipKey
          ? followerSeek.start + 1
          : followerSeek.start,
    };
  }
  const followerStart = followerSeekRef.current.start;
  useEffect(() => {
    startGenerationRef.current += 1;
    setCoordinatedStartReady(false);
  }, [isPlaying, coordinatedMasterKey, followerStart, currentProjectId]);

  useEffect(() => {
    if (!isPlaying || !isVideoClip || coordinatedStartReady) return;
    if (!requiresCoordinatedStart) {
      // Nothing to wait for: the picture is running, and later clips join it.
      setCoordinatedStartReady(true);
      return;
    }
    const gen = ++startGenerationRef.current;
    const elements = getStageMediaElements(stageRef.current);
    const pending = elements.filter((el) => !isMediaElementReadyForStart(el));
    if (pending.length === 0) {
      setCoordinatedStartReady(true);
      return;
    }

    let settled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      for (const el of pending) {
        el.removeEventListener('canplay', onMediaEvent);
        el.removeEventListener('loadeddata', onMediaEvent);
        el.removeEventListener('seeked', onMediaEvent);
        el.removeEventListener('error', onMediaEvent);
      }
    };

    const complete = () => {
      if (settled || startGenerationRef.current !== gen) return;
      settled = true;
      cleanup();
      setCoordinatedStartReady(true);
    };

    function onMediaEvent() {
      if (settled || startGenerationRef.current !== gen) return;
      if (pending.every(isMediaElementReadyForStart)) {
        complete();
      }
    }

    for (const el of pending) {
      el.addEventListener('canplay', onMediaEvent);
      el.addEventListener('loadeddata', onMediaEvent);
      el.addEventListener('seeked', onMediaEvent);
      el.addEventListener('error', onMediaEvent);
    }

    timerId = setTimeout(complete, COORDINATED_START_TIMEOUT_MS);

    return () => {
      settled = true;
      startGenerationRef.current += 1;
      cleanup();
    };
  }, [
    isPlaying,
    isVideoClip,
    requiresCoordinatedStart,
    coordinatedStartReady,
    activePreviewUrl,
    activeFollowerMembershipKey,
    currentProjectId,
    seekVersion,
  ]);

  // The clip's own speed, set again for each source because loading one resets the rate. This runs
  // before the effects below, so an element never starts at another clip's speed.
  useEffect(() => {
    if (videoRef.current && isVideoClip)
      setPlaybackRate(videoRef.current, activeSpeed * playbackRate);
  }, [activeSpeed, playbackRate, activePreviewUrl, isVideoClip, activeSlot, activeClipId]);
  useEffect(() => {
    if (audioRef.current && isAudioClip) setPlaybackRate(audioRef.current, activeAudioRate);
  }, [activeAudioRate, activeAudioUrl, isAudioClip, activeAudioId]);

  // 1. Mount / Play-Pause effect: never depends on activeOffset so playback never micro-seeks.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activePreviewUrl || !isVideoClip) return;
    const targetOffset = clampMediaOffset(video, offsetRef.current);
    if (masterPlaying) {
      if (!handedOff && video.readyState >= 1 && Math.abs(video.currentTime - targetOffset) > 0.1) {
        requestVideoSeek(video, targetOffset);
      }
      if (video.paused) {
        playMediaElement(video);
      }
    } else {
      video.pause();
    }
  }, [activePreviewUrl, isVideoClip, masterPlaying, activeSlot]);

  // 1b. Moving to another clip of the same file keeps the same video element. If that clip does
  // not continue exactly where the last one stopped (after a trim, or out of order), seek to it.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activePreviewUrl || !isVideoClip || !masterPlaying || handedOff) return;
    if (video.readyState >= 1 && Math.abs(video.currentTime - offsetRef.current) > 0.1) {
      requestVideoSeek(video, offsetRef.current);
    }
  }, [activeClipId, activeSlot]);

  const followersPlaying = masterPlaying && !(isVideoClip && primaryBuffering);
  /** Play() takes a moment to show a frame, so an upcoming clip gets going just before it starts. */
  const startsNow = (item: ActivePreviewClip) =>
    item.startSeconds - playheadSeconds <= STANDBY_STARTUP_SECONDS * playbackRate;

  useEffect(() => {
    if (!isPlaying || !isVideoClip) {
      setPrimaryBuffering(false);
    }
  }, [isPlaying, isVideoClip]);

  // 1c. Sync active audio-track clip (<audio>) Play/Pause without depending on activeAudioOffset.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !activeAudioUrl || !isAudioClip) return;
    const targetOffset = clampMediaOffset(audio, audioOffsetRef.current);
    if (followersPlaying) {
      if (audio.readyState >= 1 && Math.abs(audio.currentTime - targetOffset) > 0.15) {
        try {
          audio.currentTime = targetOffset;
        } catch {
          // Ignore seek before metadata loads.
        }
      }
      if (audio.paused) {
        playMediaElement(audio);
      }
    } else {
      setPlaybackRate(audio, activeAudioRate);
      audio.pause();
    }
  }, [activeAudioUrl, isAudioClip, followersPlaying]);

  // 1d. Re-align <audio> when moving between trimmed clips referencing the same audio asset.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !activeAudioUrl || !isAudioClip || !followersPlaying) return;
    const targetOffset = clampMediaOffset(audio, audioOffsetRef.current);
    if (audio.readyState >= 1 && Math.abs(audio.currentTime - targetOffset) > 0.15) {
      try {
        audio.currentTime = targetOffset;
      } catch {
        // Ignore seek error.
      }
    }
  }, [activeAudioId]);

  // 2. Unified video seek effect (explicit user seeks + paused scrub sync).
  // Uses explicit SeekIntent ('scrub' vs 'commit') rather than inferring from seekVersion:
  // - While playing, only explicit seekVersion changes seek (never playback-clock ticks).
  // - While paused with an active contact-sheet scrub overlay, suppress video decoding completely;
  //   on 'commit' (pointer release), flush the exact target immediately.
  useEffect(() => {
    const isExplicitSeek = seekVersion !== lastSeekVersionRef.current;
    lastSeekVersionRef.current = seekVersion;
    const wasPlaying = lastVideoPlayingRef.current;
    lastVideoPlayingRef.current = isPlaying;
    const video = videoRef.current;
    if (!video || !activePreviewUrl || !isVideoClip) return;
    if (isPlaying && !isExplicitSeek) return;
    // Pausing keeps the exact decoded frame; do not re-seek to a rounded clock position.
    if (!isPlaying && !isExplicitSeek && wasPlaying) return;
    if (activeScrubTile !== null) return;
    const intent: SeekIntent = isExplicitSeek ? seekIntent : 'scrub';
    requestVideoSeek(video, isExplicitSeek ? offsetRef.current : activeOffset, intent);
  }, [
    isPlaying,
    activeOffset,
    seekVersion,
    seekIntent,
    activePreviewUrl,
    isVideoClip,
    activeScrubTile,
  ]);

  // 2b. Unified audio seek effect: skips direct currentTime writes during 'scrub' drag;
  // during playback, re-aligns only when a real playing element drifts > 60 ms (with 400 ms cooldown).
  useEffect(() => {
    const isExplicitSeek = seekVersion !== lastAudioSeekVersionRef.current;
    lastAudioSeekVersionRef.current = seekVersion;
    const wasPlaying = lastAudioPlayingRef.current;
    lastAudioPlayingRef.current = isPlaying;
    const audio = audioRef.current;
    if (!audio || !activeAudioUrl || !isAudioClip) return;
    if (isPlaying && !isExplicitSeek) {
      if (!audio.paused && audio.readyState >= 2) {
        const targetOffset = clampMediaOffset(
          audio,
          resolvePlaybackTarget({
            capturedOffsetSeconds: activeAudioOffset,
            liveTimelineSeconds: readLiveTimelineSeconds(),
            clipStartSeconds: activeAudioStartSeconds,
            clipDurationSeconds: activeAudioDurationSeconds,
            sourceInSeconds: activeAudioSourceInSeconds,
            speed: activeAudioSpeed,
          }),
        );
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        syncPlayingAudioDrift(
          audio,
          targetOffset,
          nowMs,
          lastAudioResyncMsRef,
          undefined,
          activeAudioRate,
        );
      }
      return;
    }
    // Pausing keeps the exact decoded audio position; do not re-seek to a rounded clock position.
    if (!isPlaying && !isExplicitSeek && wasPlaying) return;
    if (seekIntent === 'scrub' && !isExplicitSeek) return;
    setPlaybackRate(audio, activeAudioRate);
    if (audio.readyState >= 1) {
      const targetOffset = clampMediaOffset(
        audio,
        isExplicitSeek ? audioOffsetRef.current : activeAudioOffset,
      );
      if (Math.abs(audio.currentTime - targetOffset) > 0.001) {
        try {
          audio.currentTime = targetOffset;
        } catch {
          // Ignore seek error.
        }
      }
    }
  }, [
    isPlaying,
    activeAudioOffset,
    activeAudioStartSeconds,
    activeAudioDurationSeconds,
    activeAudioSourceInSeconds,
    activeAudioSpeed,
    activeAudioRate,
    readLiveTimelineSeconds,
    seekVersion,
    seekIntent,
    activeAudioUrl,
    isAudioClip,
  ]);

  // 4. Master-clock rAF loop: while playing a video clip, drive timeline playhead from video.currentTime.
  // (Wall-clock playback when no primary <video> is active is owned solely by EditorShell.)
  useEffect(() => {
    if (!isPlaying || !activePreviewUrl || !isVideoClip) return undefined;
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return undefined;
    }

    let rafId = 0;
    const clipOutSec = activeSourceInSec + activeClipDurSec * activeSpeed;
    // From here on the playhead rounds into the next clip.
    const cutSec = clipOutSec - (frameStep / 2) * activeSpeed;
    const smooth = new SmoothMediaTime();

    function tick(now: number) {
      const video = videoRef.current;
      if (!video) return;

      const standby = standbyRef.current;
      const standbyEl = standby?.contiguous ? videoSlotRefs.current[standby.slot] : null;
      const incoming = standby && standbyEl && standbyEl !== video ? standbyEl : null;
      if (incoming && standby && !video.paused) {
        prerollStandby(incoming, standby, (clipOutSec - video.currentTime) / activeSpeed);
      }

      // The cut is due once the playhead would round into the next clip. Waiting longer let the
      // reported time reach the next clip first, which switched clips without handing over.
      if (video.ended || (activeClipDurSec > 0 && video.currentTime >= cutSec)) {
        if (incoming && standby && incoming.readyState >= 2) {
          handOffToStandby(video, incoming, standby);
        }
        advanceToNextClipOrStop();
        return;
      }

      if (!video.paused && !video.seeking && video.readyState >= 2) {
        // The estimate may be a little ahead, but only the video itself reaches the cut.
        const mediaSec = Math.min(
          smooth.next(video.currentTime, now, video.playbackRate),
          activeClipDurSec > 0 ? cutSec - 1e-4 : Infinity,
        );
        const timelineSec = Math.min(
          durationSeconds,
          Math.max(0, activeClipStartSec + (mediaSec - activeSourceInSec) / activeSpeed),
        );
        const nextTime = secondsToRationalTime(timelineSec, fpsNumerator, fpsDenominator, 'round');
        onPlaybackTickRef.current?.(nextTime, timelineSec);
      } else {
        smooth.reset();
      }

      rafId = window.requestAnimationFrame(tick);
    }

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    isPlaying,
    activePreviewUrl,
    isVideoClip,
    activeClipStartSec,
    activeClipDurSec,
    activeSourceInSec,
    activeSpeed,
    playbackRate,
    durationSeconds,
    fpsNumerator,
    fpsDenominator,
    frameStep,
    projectDuration,
  ]);

  const activePanelStatus = activePendingProxyUrl ? proxies.statusOf(activePendingProxyUrl) : null;
  const activePanel =
    activePendingProxyUrl && active
      ? {
          projectId: currentProjectId,
          url: activePendingProxyUrl,
          label: active.clip.label,
          ...(activePanelStatus ? { status: activePanelStatus } : {}),
        }
      : null;
  useLayoutEffect(() => {
    if (activePanel) lastPanelRef.current = activePanel;
  });
  const shownPanel =
    activePanel ??
    (panelStays && isVideoClip && lastPanelRef.current?.projectId === currentProjectId
      ? lastPanelRef.current
      : null);

  // Left out of the picture until its preview is there, which has to be said.
  const layerWaits = extraVisualClips.some(
    (layer) =>
      !layer.trackHidden &&
      resolveClipPreviewUrl(
        layer.media,
        layer.clip.missing,
        lowSpecProfile,
        failedProxyUrls,
        proxies,
      ).pendingProxyUrl,
  );

  // One that plays in the standby slot has no second video here.
  const pictureLayers = inFixedOrder(extraVisualClips, upcomingVisualClips).filter(
    ({ item }) => item.clip.id !== joinedClipId,
  );
  const drawPicture = (entry: ReturnType<typeof inFixedOrder>[number], index: number) => {
    const { item: layer, upcoming } = entry;
    const resolved = resolveClipPreviewUrl(
      layer.media,
      layer.clip.missing,
      lowSpecProfile,
      failedProxyUrls,
      proxies,
    );
    if (!resolved.previewUrl) return null;
    // The same elements stay mounted when the clip starts, already loaded.
    return (
      <div
        key={layer.clip.id}
        className="kator-preview-group"
        aria-hidden={upcoming ? true : undefined}
        style={{
          zIndex: zOrder?.get(layer.clip.id) ?? index + 1,
          opacity: upcoming ? 0 : pictureOpacity(layer),
          mixBlendMode: layer.clip.blend ?? 'normal',
        }}
      >
        <OverlayVisualLayer
          item={layer}
          previewUrl={resolved.previewUrl}
          isPlaying={followersPlaying && (!upcoming || startsNow(layer))}
          upcoming={upcoming}
          playbackRate={playbackRate}
          muted={muted}
          lowSpecProfile={lowSpecProfile}
          seekVersion={seekVersion}
          seekIntent={seekIntent}
          zIndex={zOrder?.get(layer.clip.id) ?? index + 1}
          volume={clipGain(layer)}
          pictureStyle={framedPictureStyle(layer.clip, layer.media, stage)}
          readLiveTimelineSeconds={readLiveTimelineSeconds}
          onMediaError={() => handleLayerError(resolved)}
        />
        {layer.trackHidden || upcoming ? null : (
          <PictureMasks
            clip={layer.clip}
            media={layer.media}
            stage={stage}
            zIndex={zOrder?.get(layer.clip.id) ?? index + 1}
          />
        )}
      </div>
    );
  };
  const layersIn = (groupId: string) =>
    pictureLayers.filter(
      ({ item }) => item.clip.piece?.boxed && item.clip.piece.groupId === groupId,
    );
  const groupLayers = (project?.clips ?? []).flatMap((clip): GroupLayer[] => {
    if (!project || !clip.group || !isPlacedTitle(clip)) return [];
    const pictures = layersIn(clip.id);
    if (!zOrder?.has(clip.id) && !pictures.length) return [];
    const now = clipAtTime(project, clip, drawnTime);
    const elapsed = playheadSeconds - rationalTimeToSeconds(clip.startTime);
    const fade = fadeGainAt(clip.fades, elapsed, rationalTimeToSeconds(clip.durationTime));
    return [
      {
        id: clip.id,
        style: {
          ...placedTitleStyle(now, stage, { x: 0, y: 0 }),
          opacity: ((now.look?.opacity ?? 100) / 100) * fade,
          zIndex: zOrder?.get(clip.id) ?? 0,
          mixBlendMode: clip.blend ?? undefined,
        },
        pictures: pictures.map(drawPicture),
      },
    ];
  });

  const sceneStatus = project?.clips.length === 0 ? agentScene : undefined;

  return (
    <section
      className="kator-preview-region"
      aria-label={t('preview.regionAria')}
      onClick={(event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        if (isStageSurface(target)) {
          selectAtPoint(event.clientX, event.clientY);
        } else if (
          target === event.currentTarget ||
          target.classList.contains('kator-preview-region__corner') ||
          target.classList.contains('kator-preview-viewport')
        ) {
          onClearSelection?.();
        }
      }}
      onDoubleClick={(event) => {
        const { target, clientX, clientY } = event;
        if (!onOpenGroup || !(target instanceof HTMLElement)) return;
        if (!isStageSurface(target) && !target.closest('.kator-transform')) return;
        const hit = clipAt(clientX, clientY);
        if (hit?.group) onOpenGroup(hit.id);
      }}
    >
      {onToggleInspector || onToggleTimeline || (project && panelButtons) ? (
        <div className="kator-preview-region__corner">
          {project ? panelButtons : null}
          {onToggleInspector ? (
            <ToggleButton
              variant="ghost"
              size="sm"
              className="kator-btn--icon kator-preview-inspector-toggle"
              pressed={Boolean(inspectorOpen)}
              aria-label={t('preview.toggleInspectorAria')}
              title={t('preview.toggleInspectorTitle')}
              onClick={() => onToggleInspector()}
            >
              <span
                className="kator-panel-toggle-icon"
                data-crossed={inspectorOpen ? undefined : 'true'}
                aria-hidden="true"
              >
                <SlidersIcon size={16} />
              </span>
            </ToggleButton>
          ) : null}
          {onToggleTimeline ? (
            <ToggleButton
              variant="ghost"
              size="sm"
              className="kator-btn--icon kator-preview-inspector-toggle"
              pressed={Boolean(timelineOpen)}
              aria-label={t('preview.toggleTimelineAria')}
              title={t('preview.toggleTimelineTitle')}
              onClick={() => onToggleTimeline()}
            >
              <span
                className="kator-panel-toggle-icon"
                data-crossed={timelineOpen ? undefined : 'true'}
                aria-hidden="true"
              >
                <FilmIcon size={16} />
              </span>
            </ToggleButton>
          ) : null}
        </div>
      ) : null}
      {nextVideoUrl ? (
        <video
          key={nextVideoUrl}
          data-preview-preload="next"
          src={nextVideoUrl}
          crossOrigin="anonymous"
          preload="auto"
          muted
          playsInline
          hidden
          aria-hidden="true"
        />
      ) : null}
      <ContextMenuGroup<'preview'>
        items={(payload) => {
          if (!payload) return [];
          return [
            {
              id: 'play-pause',
              label: isPlaying ? t('preview.ctx.pause') : t('preview.ctx.play'),
              shortcut: 'Space',
              icon: isPlaying ? <PauseIcon size={16} /> : <PlayIcon size={16} />,
              disabled: transportDisabled,
              onSelect: onTogglePlay,
            },
            {
              id: 'jump-start',
              label: t('preview.jumpStartAria'),
              shortcut: 'Home',
              icon: <SkipBackIcon size={16} />,
              disabled: transportDisabled,
              onSelect: onJumpStart,
            },
            {
              id: 'jump-end',
              label: t('preview.jumpEndAria'),
              shortcut: 'End',
              icon: <SkipForwardIcon size={16} />,
              disabled: transportDisabled,
              onSelect: onJumpEnd,
            },
            { type: 'separator', id: 'sep-preview-1' },
            {
              id: 'safe-zones',
              label: showSafeZones ? t('preview.safeZonesOn') : t('preview.safeZonesOff'),
              icon: <CropIcon size={16} />,
              onSelect: () => setShowSafeZones((prev) => !prev),
            },
            {
              id: 'mute-preview',
              label: muted ? t('preview.unmuteAudio') : t('preview.muteAudio'),
              icon: muted ? <VolumeIcon size={16} /> : <VolumeXIcon size={16} />,
              disabled: transportDisabled,
              onSelect: () => setMuted((prev) => !prev),
            },
            { type: 'separator', id: 'sep-preview-2' },
            {
              id: 'zoom-fit',
              label: t('preview.ctx.zoomFit'),
              disabled: zoom === 'fit',
              onSelect: () => onZoomChange('fit'),
            },
            {
              id: 'zoom-100',
              label: t('preview.ctx.zoom100'),
              disabled: zoom === '100%',
              onSelect: () => onZoomChange('100%'),
            },
          ];
        }}
      >
        <ContextMenuTrigger payload="preview" disabled={!project}>
          <div
            className={`kator-preview-viewport ${zoom === 'fit' ? '' : 'kator-preview-viewport--scrollable'}`.trim()}
            tabIndex={-1}
          >
            <div
              ref={stageRef}
              className={`kator-preview-stage ${zoom === 'fit' ? '' : 'kator-preview-stage--fixed'}`.trim()}
              data-agent-working={agentBusy ? 'true' : undefined}
              style={
                {
                  '--kator-stage-ratio': String(stage.width / stage.height),
                  '--kator-stage-aspect': `${String(stage.width)} / ${String(stage.height)}`,
                  '--kator-stage-px':
                    zoom === 'fit' ? undefined : `${String(stage.width * ZOOM_SCALE[zoom])}px`,
                } as CSSProperties
              }
              onPointerDown={startGrab}
              onDragStart={(event) => event.preventDefault()}
              data-stage={`${String(stage.width)}x${String(stage.height)}`}
            >
              <div className="kator-preview-stage__clip">
                {!project ? (
                  <div className="kator-preview-onboarding">
                    <KatorMark size={32} />
                    <strong className="kator-preview-onboarding__title">
                      {t('preview.notConnectedTitle')}
                    </strong>
                    <span className="kator-muted">
                      {t('preview.notConnectedPrefix')} <code>pnpm start</code>
                      {t('preview.notConnectedSuffix')}
                    </span>
                  </div>
                ) : mediaFailed && active ? (
                  <>
                    <StatusBadge
                      tone="danger"
                      icon={<AlertTriangleIcon size={12} />}
                      label={t('preview.mediaUnavailable')}
                    />
                    <strong>{active.clip.label}</strong>
                    <span className="kator-muted" role="status">
                      {active.media?.container === 'matroska'
                        ? t('preview.mkvUnavailable')
                        : t('preview.mediaLoadFailed')}
                    </span>
                    <span className="kator-num">
                      {timecode} · {fpsLabel}
                    </span>
                  </>
                ) : activePreviewUrl && active?.media?.kind === 'image' ? (
                  <div className="kator-preview-group" style={primaryGroupStyle}>
                    <img
                      decoding="sync"
                      src={activePreviewUrl}
                      alt={active.clip.label}
                      className="kator-preview-video kator-preview-video--image"
                      style={{ ...activeFrameStyle, zIndex: primaryZIndex }}
                      data-hidden={pictureHidden ? 'true' : undefined}
                      onError={handleMediaError}
                    />
                    {primaryMasks}
                  </div>
                ) : activePreviewUrl ? (
                  // Slots render in a fixed order: reordering would move a playing <video> in the DOM.
                  // Each has its own group, as both are on screen while one clip runs into the next.
                  <>
                    {([0, 1] as const).map((slot) => {
                      if (slot !== activeSlot && !standbyInfo) return null;
                      if (slot !== activeSlot) {
                        const shown = standbyInfo?.shown;
                        const zIndex = shown ? (zOrder?.get(shown.clip.id) ?? 0) : undefined;
                        return (
                          <div
                            key={`video-slot-${String(slot)}`}
                            className="kator-preview-group"
                            aria-hidden={shown ? undefined : true}
                            style={
                              shown
                                ? {
                                    zIndex,
                                    opacity: pictureOpacity(shown),
                                    mixBlendMode: shown.clip.blend ?? 'normal',
                                  }
                                : { opacity: 0 }
                            }
                          >
                            <video
                              key="video"
                              ref={slot === 0 ? setVideoSlot0 : setVideoSlot1}
                              crossOrigin="anonymous"
                              muted={!shown || muted || shown.trackMuted}
                              playsInline
                              preload="auto"
                              aria-hidden="true"
                              data-preview-standby={standbyInfo?.clipId}
                              data-hidden={shown?.trackHidden ? 'true' : undefined}
                              data-transparent={shown?.media?.transparent ? 'true' : undefined}
                              className={
                                shown
                                  ? 'kator-preview-video'
                                  : 'kator-preview-video kator-preview-video--standby'
                              }
                              style={
                                shown
                                  ? {
                                      ...framedPictureStyle(shown.clip, shown.media, stage),
                                      zIndex,
                                    }
                                  : { ...standbyInfo?.frameStyle, opacity: 0, zIndex: 0 }
                              }
                              onError={standbyInfo?.onError}
                            />
                            {shown && !shown.trackHidden ? (
                              <PictureMasks
                                clip={shown.clip}
                                media={shown.media}
                                stage={stage}
                                zIndex={zIndex ?? 0}
                              />
                            ) : null}
                          </div>
                        );
                      }
                      return (
                        <div
                          key={`video-slot-${String(slot)}`}
                          className="kator-preview-group"
                          style={primaryGroupStyle}
                        >
                          <video
                            key="video"
                            ref={slot === 0 ? setVideoSlot0 : setVideoSlot1}
                            crossOrigin="anonymous"
                            // No thumbnail poster: browsers keep a poster up while a paused video sits on its
                            // first frame, so the monitor would show a small sample of a later frame instead
                            // of the frame at the playhead.
                            muted={videoMuted}
                            data-hidden={pictureHidden ? 'true' : undefined}
                            data-transparent={active?.media?.transparent ? 'true' : undefined}
                            playsInline
                            preload={lowSpecProfile ? 'metadata' : 'auto'}
                            className="kator-preview-video"
                            style={{ ...activeFrameStyle, zIndex: primaryZIndex }}
                            onPlay={(event) => {
                              const video = event.currentTarget;
                              if (
                                !video.seeking &&
                                !seekScheduler.inFlight &&
                                seekScheduler.pendingTarget === null
                              ) {
                                setPrimaryBuffering(false);
                              }
                              resumeSharedAudioContext();
                            }}
                            onWaiting={() => setPrimaryBuffering(true)}
                            onSeeking={() => setPrimaryBuffering(true)}
                            onLoadedData={() => setLoadedVideoUrl(mountedVideoUrl)}
                            onCanPlay={(event) => {
                              setLoadedVideoUrl(mountedVideoUrl);
                              const video = event.currentTarget;
                              if (
                                !video.seeking &&
                                !seekScheduler.inFlight &&
                                seekScheduler.pendingTarget === null
                              ) {
                                setPrimaryBuffering(false);
                              }
                            }}
                            onLoadedMetadata={(event) => {
                              const video = event.currentTarget;
                              if (video !== videoRef.current) return;
                              seekScheduler.onLoadedMetadata(
                                video,
                                offsetRef.current,
                                seekScheduler.generation,
                              );
                              if (masterPlaying && video.paused) {
                                playMediaElement(video);
                              }
                            }}
                            onSeeked={(event) => {
                              const video = event.currentTarget;
                              if (video !== videoRef.current) return;
                              // Before the next seek begins: from then on there is no frame to copy.
                              if (!isPlaying) copyPicture(video);
                              const gen = seekScheduler.generation;
                              const expectedSeekVersion = latestSeekVersionRef.current;
                              seekScheduler.onSeeked(video, gen);
                              if (
                                !video.seeking &&
                                !seekScheduler.inFlight &&
                                seekScheduler.pendingTarget === null
                              ) {
                                setPrimaryBuffering(false);
                              }
                              if (awaitingCommittedFrame && !activeScrubTile) {
                                window.requestAnimationFrame(() => {
                                  if (
                                    seekScheduler.generation !== gen ||
                                    latestSeekVersionRef.current !== expectedSeekVersion ||
                                    video.dataset.firstFrame !== undefined
                                  ) {
                                    return;
                                  }
                                  setAwaitingCommittedFrame(false);
                                });
                              }
                            }}
                            onEnded={() => {
                              if (isPlaying) {
                                advanceToNextClipOrStop();
                              }
                            }}
                            onError={handleMediaError}
                          />
                          {primaryMasks}
                        </div>
                      );
                    })}
                  </>
                ) : active?.clip.missing ? (
                  <>
                    <StatusBadge
                      tone="danger"
                      icon={<AlertTriangleIcon size={12} />}
                      label={t('preview.missingMedia')}
                    />
                    <strong>{active.clip.label}</strong>
                    <span className="kator-num">
                      {timecode} · {fpsLabel}
                    </span>
                  </>
                ) : sceneStatus ? (
                  sceneStatus.still ? (
                    <img
                      className="kator-preview-agent-still"
                      src={`data:image/png;base64,${sceneStatus.still.pngBase64}`}
                      alt={t('preview.agentSceneStill', { name: sceneStatus.still.name })}
                    />
                  ) : null
                ) : project.clips.length === 0 ? (
                  <div className="kator-preview-onboarding">
                    <strong className="kator-preview-onboarding__title">
                      {t('preview.emptyTimeline')}
                    </strong>
                    <span className="kator-muted">
                      {project.media.length === 0
                        ? t('preview.importEpisodeStart')
                        : t('preview.addClipFromMedia')}
                    </span>
                    {emptyAction}
                  </div>
                ) : null}
                {project ? (
                  // Kept while there is no video, so that it can stand in for one.
                  <div className="kator-preview-held" style={primaryGroupStyle}>
                    <canvas
                      ref={heldFrameRef}
                      className="kator-preview-held-frame"
                      data-hidden={pictureHidden ? 'true' : undefined}
                      aria-hidden="true"
                    />
                  </div>
                ) : null}
                {shownPanel ? (
                  <ProxyPreparationPanel
                    status={shownPanel.status}
                    label={shownPanel.label}
                    onCancel={() => proxies.cancel(shownPanel.url)}
                    onRetry={() => proxies.retry(shownPanel.url)}
                    onOpenStorage={onOpenPreviewStorage}
                  />
                ) : null}
                {shownPanel ? null : isVideoClip &&
                  mountedVideoUrl &&
                  !pictureHidden &&
                  loadedVideoUrl !== mountedVideoUrl ? (
                  <PreparingNotice key={`preparing-${mountedVideoUrl}`} />
                ) : layerWaits ? (
                  <PreparingNotice key="preparing-layer" />
                ) : null}
                {displayedScrubOverlay ? (
                  <div
                    data-contact-sheet-overlay="true"
                    data-stale={activeScrubTile ? undefined : 'true'}
                    aria-label={t('preview.scrubPreviewAria')}
                    style={{
                      position: 'absolute',
                      inset: 0,
                      pointerEvents: 'none',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: displayedScrubOverlay.source
                        ? '#000'
                        : 'rgba(0, 0, 0, 0.85)',
                    }}
                  >
                    {/* In the exact picture rectangle, so that it matches the video and its handles. */}
                    <div
                      style={{
                        position: 'absolute',
                        ...displayedScrubOverlay.place,
                        backgroundImage: `url("${displayedScrubOverlay.sheet.imageUrl}")`,
                        ...sheetTilePosition(
                          displayedScrubOverlay.tile,
                          displayedScrubOverlay.source,
                        ),
                      }}
                    />
                    <span
                      style={{
                        position: 'absolute',
                        top: '8px',
                        right: '8px',
                        padding: '2px 6px',
                        fontSize: 'var(--kator-size-small)',
                        borderRadius: '3px',
                        backgroundColor: 'rgba(0, 0, 0, 0.75)',
                        color: '#e5e7eb',
                      }}
                    >
                      Scrub preview
                    </span>
                  </div>
                ) : null}
                {pictureLayers.filter(({ item }) => !isBoxed(item)).map(drawPicture)}
                <ShapeMasks
                  pictures={[
                    ...activeVisualClips,
                    ...upcomingVisualClips,
                    ...[...activeTitles.map(({ clip }) => clip), ...activeGroups].map((clip) => ({
                      clip,
                      media: undefined,
                    })),
                    ...(standbyInfo ? [standbyInfo.picture] : []),
                  ]}
                  clips={project?.clips ?? []}
                  stage={stage}
                  loadText={loadShapeText}
                />
                {project ? (
                  <TemplateOverlays
                    project={project}
                    playhead={playhead}
                    drawnTime={drawnTime}
                    loadImage={loadTemplateImage}
                    zIndexByClipId={zOrder}
                    groups={groupLayers}
                  />
                ) : null}
                {project?.tracks.some((track) => track.kind === 'captions') ? (
                  <CaptionOverlay
                    project={project}
                    playhead={playhead}
                    loadImage={loadCaptionImage}
                    isDraftingStyle={isDraftingCaptionStyle}
                    isScrubbing={isScrubbing || seekIntent === 'scrub'}
                  />
                ) : null}
                {/* One list, so the cue's element is kept when it becomes the main one. */}
                {[
                  activeAudioUrl && isAudioClip ? (
                    <audio
                      key={activeAudioUrl}
                      ref={audioRef}
                      src={activeAudioUrl}
                      crossOrigin="anonymous"
                      muted={audioMuted}
                      preload={lowSpecProfile ? 'metadata' : 'auto'}
                      onPlay={resumeSharedAudioContext}
                      onError={() => handleSoundError(activeAudioUrl)}
                      onLoadedMetadata={(event) => {
                        const audio = event.currentTarget;
                        const targetOffset = clampMediaOffset(audio, audioOffsetRef.current);
                        if (Math.abs(audio.currentTime - targetOffset) > 0.001) {
                          try {
                            audio.currentTime = targetOffset;
                          } catch {
                            // Ignore seek error.
                          }
                        }
                        if (followersPlaying && audio.paused) {
                          playMediaElement(audio);
                        }
                      }}
                    />
                  ) : null,
                  audioCue ? (
                    <audio
                      key={audioCue.url}
                      ref={audioCueRef}
                      data-preview-upcoming="true"
                      src={audioCue.url}
                      crossOrigin="anonymous"
                      muted
                      preload="auto"
                    />
                  ) : null,
                ]}
                {inFixedOrder(extraAudioClips, upcomingExtraAudioClips).map((entry) => {
                  const { item: audioItem, upcoming } = entry;
                  const url = audioUrlOf(audioItem);
                  if (!url) return null;
                  return (
                    <ExtraAudioLayer
                      key={audioItem.clip.id}
                      item={audioItem}
                      previewUrl={url}
                      isPlaying={followersPlaying && (!upcoming || startsNow(audioItem))}
                      upcoming={upcoming}
                      playbackRate={playbackRate}
                      muted={muted}
                      lowSpecProfile={lowSpecProfile}
                      seekVersion={seekVersion}
                      seekIntent={seekIntent}
                      volume={clipGain(audioItem)}
                      readLiveTimelineSeconds={readLiveTimelineSeconds}
                      onMediaError={handleSoundError}
                    />
                  );
                })}
                {project && ocrRegionActive && ocrRegion && onOcrRegionChange ? (
                  <div className="kator-preview-ocr-frame" style={ocrPictureStyle}>
                    <OcrRegionOverlay region={ocrRegion} onChange={onOcrRegionChange} />
                  </div>
                ) : null}
                {project && showSafeZones ? (
                  <div
                    className={`kator-preview-safezones ${stage.height > stage.width ? 'kator-preview-safezones--reel' : ''}`.trim()}
                    aria-hidden="true"
                  >
                    <div className="kator-preview-safezones__frame">
                      <Chip
                        variant="caption"
                        tone="overlay"
                        className="kator-preview-safezones__tag"
                      >
                        {stage.height > stage.width
                          ? 'Reels guide · check in the app'
                          : 'Title-safe guide (90%)'}
                      </Chip>
                    </div>
                    {stage.height > stage.width ? (
                      <>
                        <div className="kator-preview-safezones__reel-top" />
                        <div className="kator-preview-safezones__reel-right" />
                        <div className="kator-preview-safezones__reel-bottom" />
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
              {project && onSelectClip && !isPlaying ? (
                <PreviewHover
                  stageRef={stageRef}
                  project={project}
                  playhead={playhead}
                  boxedClipId={editable?.clip.id}
                  openGroupId={openGroupId}
                />
              ) : null}
              {editable && clipEditing ? (
                <PreviewTransform
                  clip={editable.clip}
                  media={editable.media}
                  stage={stage}
                  handlers={clipEditing}
                  onPickAt={selectAtPoint}
                  isOnOther={isOnOtherClip}
                  group={editableGroup}
                />
              ) : null}
            </div>
          </div>
        </ContextMenuTrigger>
      </ContextMenuGroup>

      <div className="kator-preview-controls">
        {/* The ruler is how the playhead is dragged. This is the same control for the keyboard and
            screen readers: out of sight until it has focus. */}
        <input
          type="range"
          className="kator-scrub-slider kator-preview-seek"
          aria-label={t('preview.scrubPlayheadAria')}
          min={0}
          max={durationSeconds > 0 ? durationSeconds : 1}
          step={frameStep}
          value={durationSeconds > 0 ? Math.min(playheadSeconds, durationSeconds) : 0}
          disabled={!project || durationSeconds <= 0}
          style={
            {
              '--kator-slider-pct': `${durationSeconds > 0 ? Math.min(100, Math.max(0, (playheadSeconds / durationSeconds) * 100)) : 0}%`,
            } as CSSProperties
          }
          onChange={(event) => {
            const seconds = Number(event.target.value);
            if (!Number.isFinite(seconds)) return;
            onSeekTime(secondsToRationalTime(seconds, fpsNumerator, fpsDenominator, 'round'));
          }}
        />

        <div
          className="kator-preview-transport"
          data-agent-scene={sceneStatus ? 'true' : undefined}
          role="toolbar"
          aria-label={t('preview.transportAria')}
        >
          {sceneStatus ? (
            <>
              <div className="kator-preview-scene-summary" role="status">
                <span className="kator-preview-scene-summary__icon" aria-hidden="true">
                  <FilmIcon size={16} />
                </span>
                <span className="kator-preview-scene-summary__text">
                  {sceneStatus.still ? (
                    <>
                      <span className="kator-muted">{t('preview.agentStillLabel')}</span>
                      <strong title={sceneStatus.still.name}>{sceneStatus.still.name}</strong>
                    </>
                  ) : (
                    <strong>{t('preview.agentPreparing')}</strong>
                  )}
                </span>
              </div>
              {sceneStatus.progress ? (
                <SceneRenderProgress progress={sceneStatus.progress} />
              ) : null}
            </>
          ) : (
            <>
              <div className="kator-preview-transport__side">
                <span
                  className="kator-num kator-preview-timecode"
                  aria-label={t('preview.playheadTimecodeAria')}
                >
                  {timecode}
                </span>
                <span className="kator-muted" aria-hidden="true">
                  /
                </span>
                <span
                  className="kator-num kator-muted"
                  aria-label={t('preview.sequenceDurationAria')}
                >
                  {durationTimecode}
                </span>
                {shuttleRate !== 1 ? (
                  <span
                    className="kator-num kator-preview-rate"
                    aria-label={
                      shuttleRate < 0
                        ? t('preview.reverseRateAria', { rate: -shuttleRate })
                        : t('preview.rateAria', { rate: shuttleRate })
                    }
                  >
                    {`${shuttleRate < 0 ? '−' : ''}${String(Math.abs(shuttleRate))}×`}
                  </span>
                ) : null}
              </div>

              <TransportButtons
                disabled={transportDisabled}
                isPlaying={isPlaying || shuttleRate < 0}
                actions={transportActions}
              />
            </>
          )}

          <div className="kator-preview-transport__side kator-preview-transport__side--right">
            {project ? (
              <SafeZoneToggle
                on={showSafeZones}
                portrait={stage.height > stage.width}
                onChange={setShowSafeZones}
              />
            ) : null}
            <ZoomSelect
              id="kator-preview-zoom"
              ariaLabel={t('preview.zoomAria')}
              size="sm"
              placement="top"
              value={zoom}
              options={zoomOptions}
              onChange={onZoomChange}
            />
            {sceneStatus ? null : (
              <MuteButton
                muted={muted}
                volume={monitorVolume}
                disabled={transportDisabled}
                onMutedChange={setMuted}
                onVolumeChange={setMonitorVolume}
              />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
