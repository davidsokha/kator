import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import type { AgentRenderedClip, ClipFades, RationalTime } from '@kator/contracts';
import { FADE_MAX_MS, rationalTimeToSeconds, secondsToRationalTime } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { usePlaybackTicks, type PlaybackClock } from './playback-clock.js';
import {
  AlertTriangleIcon,
  AudioWaveformIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseGapIcon,
  FitWidthIcon,
  CopyIcon,
  CubeIcon,
  PasteIcon,
  RippleTrimIcon,
  EyeIcon,
  EyeOffIcon,
  LinkIcon,
  LockIcon,
  MagnetIcon,
  PlusIcon,
  PlayIcon,
  CloseIcon,
  MarkerIcon,
  ScissorsIcon,
  ShapesIcon,
  ArrowLeftIcon,
  StackIcon,
  TextTIcon,
  UnlinkIcon,
  UnlockIcon,
  VolumeIcon,
  VolumeXIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from '../ui/icons.js';
import {
  Button,
  ContextMenuGroup,
  ContextMenuTrigger,
  DropdownMenu,
  EmptyState,
  IconButton,
  Popover,
  Segmented,
  StatusBadge,
  ToggleButton,
  type ContextMenuEntry,
} from '../ui/primitives.js';
import type { SeekIntent } from './preview-seek-scheduler.js';
import {
  formatTimebaseLabel,
  getProjectDuration,
  LAYOUT_LIMITS,
  type MediaItemView,
  type SelectionMode,
  formatTimecode,
  type TimelineClipView,
  type TimelineTrackView,
  type WorkspaceProjectView,
} from './workspace-store.js';
import {
  isPropertyLocked,
  pixelsToFrames,
  planAddTrack,
  planEditIntent,
  planMoveClips,
  planRemoveTrack,
  planRestoreAudio,
  planSeparateAudio,
  planTrackFlag,
  planTrimEdge,
  snapDelta,
  withLinkedClips,
  toFrames,
  type EditPlan,
  type TrackFlag,
  type PlannedEdit,
} from './edit-planning.js';
import { clipBeatsUrl } from './beat-markers.js';
import { TimelineMarkers } from './TimelineMarkers.js';
import { planRippleTrim } from './ripple-planning.js';
import { isDrawnShape } from './drawn-shape-planning.js';
import { TemplateComposer, type TemplateComposerProps } from './TemplateComposer.js';
import { MotionComposer, type MotionComposerProps } from './MotionComposer.js';
import type { SubmitEditOptions } from './optimistic-edit.js';
import { speakerColors } from './script-lines.js';
import { planFades } from './look-planning.js';
import { planTransitionType } from './transition-planning.js';
import { isTextEntryTarget, shouldSuppressShortcut, type EditIntent } from './shortcuts.js';
import { keyframeParts } from './keyframe-view.js';
import { TimelineKeyframes } from './TimelineKeyframes.js';
import { Filmstrip, filmstripFrameCount, filmstripSpriteUrl } from './filmstrip.js';
import {
  buildWaveformSvgPath,
  getCachedMediaWaveformPeaks,
  loadMediaWaveformPeaks,
  serverPeaksUrl,
  sliceWaveformPeaks,
  WAVEFORM_BAR_PITCH,
  waveformBarCountForWidth,
} from './waveform.js';

export interface TimelineProposalDiff {
  readonly addedIds: ReadonlySet<string>;
  readonly modifiedIds: ReadonlySet<string>;
  readonly removedIds?: ReadonlySet<string> | undefined;
}

export interface TimelineProposalPreview {
  readonly mode: 'before' | 'after';
  /** True while an agent turn is still running and staging/refining edits live. */
  readonly live?: boolean | undefined;
  readonly onModeChange: (mode: 'before' | 'after') => void;
  /** Number of grouped navigable changes (stepper only renders when >= 2). */
  readonly changeCount?: number | undefined;
  /** Zero-based index of the currently focused change stop. */
  readonly changeIndex?: number | undefined;
  readonly onStepChange?: ((delta: -1 | 1) => void) | undefined;
}

const NO_RENDERED_CLIPS: readonly AgentRenderedClip[] = [];

export interface TimelinePanelProps {
  readonly agentRenderedClips?: readonly AgentRenderedClip[] | undefined;
  readonly playingRenderedClipId?: string | undefined;
  readonly onPlayRenderedClip?: ((mediaId: string) => void) | undefined;
  readonly project: WorkspaceProjectView | null;
  readonly height?: number | undefined;
  readonly zoomPxPerSecond: number;
  readonly playhead: RationalTime;
  /** While playing, the playhead marker follows this clock without rendering the timeline. */
  readonly playbackClock?: PlaybackClock | undefined;
  readonly isPlaying?: boolean | undefined;
  readonly selectedClipIds: readonly string[];
  readonly proposalDiff?: TimelineProposalDiff | null | undefined;
  readonly proposalPreview?: TimelineProposalPreview | undefined;
  readonly onZoomStep: (delta: number) => void;
  readonly onZoomChange: (pxPerSecond: number) => void;
  readonly onZoomReset: () => void;
  readonly onSeekTime: (time: RationalTime, intent?: SeekIntent) => void;
  readonly onSelectClip: (
    id: string | undefined,
    mode: SelectionMode,
    orderedIds: readonly string[],
  ) => void;
  /** Clears timeline and media selection when the person clicks empty timeline space. */
  readonly onClearSelection?: (() => void) | undefined;
  /**
   * Submits a planned manual edit to the server. Resolves when the server has answered and the
   * project has been refreshed, so the drag preview can stay in place until then.
   */
  readonly onSubmitEdit?:
    ((plan: PlannedEdit, options?: SubmitEditOptions) => Promise<unknown>) | undefined;
  /** Adds a title with a soft whoosh as one edit; the choice is hidden without it. */
  readonly onSubmitTitleWithWhoosh?: TemplateComposerProps['onSubmitWithWhoosh'];
  /** Plans and bakes a new motion sequence at the playhead. */
  readonly onSubmitMotionSequence?: MotionComposerProps['onSubmitMotionSequence'] | undefined;
  /** True while edits cannot be sent (no connection, another edit pending, recovery needed). */
  readonly editingDisabled?: boolean | undefined;
  /** Requests a toolbar edit (split at the playhead). */
  readonly onEditIntent?: ((intent: EditIntent) => void) | undefined;
  /** Shows only the pieces of a group, and goes back to the film. */
  readonly onOpenGroup?: ((groupId: string) => void) | undefined;
  readonly onCloseGroup?: (() => void) | undefined;
  /** Opens the beat dialog for a clip that plays sound. */
  readonly onFindBeats?: ((clipId: string) => void) | undefined;
  /** The marker whose name is being edited. */
  readonly openMarkerId?: string | null | undefined;
  readonly onOpenMarkerChange?: ((markerId: string | null) => void) | undefined;
  /** Whether copied clips can be pasted. */
  readonly canPaste?: boolean | undefined;
  /** Track lane currently highlighted as a target for a media-bin drag. */
  readonly mediaDropTrackId?: string | null | undefined;
  /** Why the last edit was refused, if it was. */
  readonly notice?: string | null | undefined;
  /** Dismisses the current timeline notice. */
  readonly onDismissNotice?: (() => void) | undefined;
}

type DragMode = 'start' | 'end' | 'move';

/** What a context-menu trigger points at. The clip or track is looked up when the menu draws. */
interface TimelineMenuPayload {
  readonly kind: 'clip' | 'track' | 'lane';
  readonly id: string;
}

interface DragPreview {
  readonly clipId: string;
  readonly start: number;
  readonly length: number;
  readonly trackId?: string | undefined;
  /** The other clips this drag moves, by ID. */
  readonly moved: ReadonlyMap<string, { readonly start: number; readonly trackId?: string }>;
}

function dragPreviewOf(
  project: WorkspaceProjectView,
  clipId: string,
  plan: PlannedEdit,
): DragPreview {
  const clips = new Map(project.clips.map((clip) => [clip.id, clip]));
  const moved = new Map<string, { readonly start: number; readonly trackId?: string }>();
  for (const command of plan.commands) {
    if (command.kind === 'move') {
      moved.set(command.clipId, {
        start: toFrames(command.at, project),
        trackId: command.trackId,
      });
    } else if (command.kind === 'shiftClips') {
      const delta = toFrames(command.delta, project);
      for (const id of command.clipIds) {
        const clip = clips.get(id);
        if (clip) moved.set(id, { start: toFrames(clip.startTime, project) + delta });
      }
    }
  }
  return { clipId, ...plan.preview, moved };
}

interface ClipDragState {
  readonly clipId: string;
  /** The selected clips that move with it; only itself when it was not selected. */
  readonly groupIds: readonly string[];
  readonly mode: DragMode;
  readonly originX: number;
  readonly originY: number;
  readonly pointerId: number;
  moved: boolean;
  plan: EditPlan | null;
  /** Removes the Escape listener that cancels this drag. */
  stopListening: () => void;
}

/** Below this width a clip shows no label or badges, only its outline and thumbnail. */
const COMPACT_CLIP_PX = 24;

/** Pointer travel before a press on a clip becomes a drag rather than a click. */
const DRAG_THRESHOLD_PX = 4;

/** How close, in pixels, a dragged edge must come to another edge to snap to it. */
const SNAP_PX = 8;

const TRACK_HEADER_WIDTH = 136;
const LANE_LEAD_PX = 12;
/** Room kept after the last clip, also when the timeline is fitted. */
const TRAIL_PX = 24;
/** More room after the last clip, to drop there, once the timeline scrolls anyway. */
const SCROLLED_TRAIL_SECONDS = 4;
const PLAYHEAD_FOLLOW_MARGIN_PX = 24;
const MIN_MAJOR_TICK_PX = 80;
const MIN_MINOR_TICK_PX = 16;

const RULER_INTERVAL_STEPS: readonly {
  readonly major: number;
  readonly minors: readonly number[];
}[] = [
  { major: 10, minors: [2, 5, 10] },
  { major: 15, minors: [5, 15] },
  { major: 30, minors: [5, 10, 15, 30] },
  { major: 60, minors: [15, 30, 60] },
  { major: 120, minors: [30, 60, 120] },
  { major: 300, minors: [60, 150, 300] },
  { major: 600, minors: [120, 300, 600] },
  { major: 900, minors: [300, 900] },
  { major: 1800, minors: [300, 600, 900, 1800] },
  { major: 3600, minors: [600, 900, 1800, 3600] },
  { major: 7200, minors: [1800, 3600, 7200] },
  { major: 14400, minors: [3600, 7200, 14400] },
  { major: 21600, minors: [3600, 7200, 21600] },
  { major: 43200, minors: [7200, 14400, 43200] },
];

/**
 * The ruler's span in seconds: it fills the visible time area, and reaches past the last clip.
 * A sequence that fits never makes the ruler wider than the area, so it never scrolls.
 */
export function computeRulerSeconds(
  durationSeconds: number,
  zoomPxPerSecond: number,
  viewportBodyWidth: number,
): number {
  if (!(viewportBodyWidth > 0)) return Math.max(18, Math.ceil(durationSeconds) + 4);
  // A pixel less than there is, as the measured width is rounded.
  const visiblePx = viewportBodyWidth - TRACK_HEADER_WIDTH - LANE_LEAD_PX * 2 - 1;
  const contentPx = durationSeconds * zoomPxPerSecond + TRAIL_PX;
  const extraPx = Math.min(
    SCROLLED_TRAIL_SECONDS * zoomPxPerSecond,
    Math.max(0, contentPx - visiblePx),
  );
  return Math.max(visiblePx, contentPx + extraPx) / zoomPxPerSecond;
}

/**
 * Computes the timeline zoom (in px/s, fractional when needed) that fits the whole sequence
 * inside `viewportBodyWidth`, or null when the viewport or duration is not measurable yet.
 */
export function computeFitTimelineZoom(
  durationSeconds: number,
  viewportBodyWidth: number,
): number | null {
  const availableWidth = viewportBodyWidth - TRACK_HEADER_WIDTH - LANE_LEAD_PX * 2 - TRAIL_PX - 1;
  if (!(durationSeconds > 0) || !(availableWidth > 0)) return null;
  const raw = availableWidth / durationSeconds;
  return Math.min(LAYOUT_LIMITS.timelineZoom.max, Math.max(LAYOUT_LIMITS.timelineZoom.min, raw));
}

/**
 * Scrolls horizontally only as far as needed to keep the playhead inside the time area, clear of
 * the sticky track headers and with a small leading/trailing margin. Returns `scrollLeft` itself
 * when no overflow or no measurements exist.
 */
export function computePlayheadFollowScrollLeft({
  playheadX,
  scrollLeft,
  clientWidth,
  scrollWidth,
  stickyLeftPx = TRACK_HEADER_WIDTH,
  marginPx = PLAYHEAD_FOLLOW_MARGIN_PX,
}: {
  /** Playhead position in pixels from the left edge of the scrollable canvas. */
  readonly playheadX: number;
  readonly scrollLeft: number;
  readonly clientWidth: number;
  readonly scrollWidth: number;
  readonly stickyLeftPx?: number;
  readonly marginPx?: number;
}): number {
  if (!(clientWidth > 0) || !(scrollWidth > clientWidth)) return Math.max(0, scrollLeft);
  const maxScroll = Math.max(0, scrollWidth - clientWidth);
  const current = Math.min(maxScroll, Math.max(0, scrollLeft));
  const visibleLeft = current + stickyLeftPx;
  const visibleRight = current + clientWidth;
  const safeLeft = visibleLeft + marginPx;
  const safeRight = Math.max(safeLeft, visibleRight - marginPx);
  if (playheadX > safeRight) {
    return Math.min(maxScroll, Math.max(current, playheadX - clientWidth + marginPx));
  }
  if (playheadX < safeLeft) {
    return Math.max(0, Math.min(current, playheadX - stickyLeftPx - marginPx));
  }
  return current;
}

/**
 * Picks major label and minor tick intervals in seconds so normal zoom keeps its existing cadence
 * while zoomed-out long timelines never crowd or overlap ruler labels.
 */
export function computeRulerIntervals(zoomPxPerSecond: number): {
  readonly majorStep: number;
  readonly tickStep: number;
} {
  if (zoomPxPerSecond >= 72) return { majorStep: 1, tickStep: 0.5 };
  if (zoomPxPerSecond > 24) return { majorStep: 2, tickStep: 1 };
  if (zoomPxPerSecond >= 12) return { majorStep: 5, tickStep: 1 };

  const safeZoom = Math.max(LAYOUT_LIMITS.timelineZoom.min, zoomPxPerSecond);
  for (const step of RULER_INTERVAL_STEPS) {
    if (step.major * safeZoom >= MIN_MAJOR_TICK_PX) {
      const tickStep =
        step.minors.find((minor) => minor * safeZoom >= MIN_MINOR_TICK_PX) ?? step.major;
      return { majorStep: step.major, tickStep };
    }
  }
  let majorStep = 43200;
  while (majorStep * safeZoom < MIN_MAJOR_TICK_PX) {
    majorStep *= 2;
  }
  return { majorStep, tickStep: majorStep / 2 };
}

export function formatZoomLabel(pxPerSecond: number): string {
  if (pxPerSecond >= 10) return `${String(Math.round(pxPerSecond))}px/s`;
  if (pxPerSecond >= 1) return `${String(Number(pxPerSecond.toFixed(1)))}px/s`;
  if (pxPerSecond >= 0.05) return `${String(Number(pxPerSecond.toFixed(2)))}px/s`;
  return `${String(Number(pxPerSecond.toFixed(3)))}px/s`;
}

/** Selects every listed clip: the first replaces the selection, then a range reaches the last. */
function selectAllOf(
  onSelectClip: TimelinePanelProps['onSelectClip'],
  ids: readonly string[],
): void {
  if (ids.length === 0) return;
  onSelectClip(ids[0], 'replace', ids);
  if (ids.length > 1) onSelectClip(ids[ids.length - 1], 'range', ids);
}

function fadeWidth(ms: number, durationSeconds: number): string {
  return `${String(Math.min(100, ms / 10 / durationSeconds))}%`;
}

function getSelectionMode(event: MouseEvent<HTMLButtonElement>): SelectionMode {
  if (event.shiftKey) return 'range';
  if (event.ctrlKey || event.metaKey) return 'toggle';
  return 'replace';
}

function formatRulerTime(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const hours = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function splitTrackLabel(
  label: string,
  fallbackId: string,
  kind: TimelineTrackView['kind'],
  t: ReturnType<typeof useI18n>['t'],
): { code: string; name: string } {
  // Tracks Kator makes for generated sound: their ids are too long for the header.
  if (fallbackId === 'audio-speech')
    return { code: 'TTS', name: t('timeline.trackDefault.speech') };
  if (fallbackId === 'audio-dub-km') return { code: 'DUB', name: t('timeline.trackDefault.dub') };
  if (kind === 'captions') return { code: 'SUB', name: t('timeline.trackDefault.captions') };
  const parts = label.trim().split(/\s+/);
  if (parts.length >= 2 && parts[0]) {
    return { code: parts[0].toUpperCase(), name: parts.slice(1).join(' ') };
  }
  if (parts.length === 1 && parts[0] && parts[0].toLowerCase() === fallbackId.toLowerCase()) {
    const defaultName =
      kind === 'video'
        ? t('timeline.trackDefault.video')
        : kind === 'audio'
          ? t('timeline.trackDefault.audio')
          : t('timeline.trackDefault.overlay');
    return { code: fallbackId.toUpperCase(), name: defaultName };
  }
  return { code: fallbackId.toUpperCase(), name: label };
}

const TimelineRulerTicks = memo(function TimelineRulerTicks({
  rulerSeconds,
  zoomPxPerSecond,
  majorStep,
  tickStep,
  laneMinWidth,
}: {
  readonly rulerSeconds: number;
  readonly zoomPxPerSecond: number;
  readonly majorStep: number;
  readonly tickStep: number;
  readonly laneMinWidth: number;
}) {
  const tickMarks = useMemo(() => {
    const tickCount = Math.floor(rulerSeconds / tickStep) + 1;
    return Array.from({ length: tickCount }, (_, index) => Number((index * tickStep).toFixed(2)));
  }, [rulerSeconds, tickStep]);
  const zoomedOut = zoomPxPerSecond < LAYOUT_LIMITS.timelineZoom.sliderMin;

  return (
    <>
      {tickMarks.map((sec) => {
        const isMajor = Number.isInteger(sec) && sec % majorStep === 0;
        const leftPx = sec * zoomPxPerSecond + LANE_LEAD_PX;
        const alignEndLeft =
          zoomedOut && isMajor && laneMinWidth - leftPx < 64 && majorStep * zoomPxPerSecond >= 115;
        return (
          <span
            key={sec}
            className={`kator-timeline-tick kator-num ${isMajor ? 'kator-timeline-tick--major' : 'kator-timeline-tick--minor'}`}
            style={{ left: `${leftPx}px` }}
          >
            {isMajor ? (
              <span
                className={`kator-timeline-tick__label${alignEndLeft ? ' kator-timeline-tick__label--end' : ''}`}
              >
                {formatRulerTime(sec)}
              </span>
            ) : null}
          </span>
        );
      })}
    </>
  );
});

/**
 * Tracks in the order their rows are drawn: the top row is the layer on top of the picture, and
 * sound sits below. The project stores tracks bottom layer first, and subtitles are always drawn
 * over everything else. Display only: the stored order, and so preview and export, is untouched.
 */
export function timelineRows(tracks: readonly TimelineTrackView[]): readonly TimelineTrackView[] {
  const captions = tracks.filter((track) => track.kind === 'captions');
  const audio = tracks.filter((track) => track.kind === 'audio');
  const pictures = tracks.filter((track) => track.kind !== 'captions' && track.kind !== 'audio');
  return [...captions, ...pictures.reverse(), ...audio];
}

const TRACK_HEIGHT_MIN = 32;
const TRACK_HEIGHT_MAX = 240;
const TRACK_HEIGHT_DEFAULT: Record<TimelineTrackView['kind'], number> = {
  video: 88,
  audio: 64,
  overlay: 54,
  captions: 40,
};
const TRACK_HEIGHTS_KEY = 'kator.timeline.trackHeights';

function clampTrackHeight(height: number): number {
  return Math.round(Math.min(TRACK_HEIGHT_MAX, Math.max(TRACK_HEIGHT_MIN, height)));
}

/**
 * Scales track row heights proportionally to fit `availableHeight` without shrinking below
 * `TRACK_HEIGHT_MIN` or stretching past each track kind's default height.
 */
export function computeFitTrackHeights(
  tracks: readonly TimelineTrackView[],
  availableHeight: number,
): Record<string, number> | null {
  if (tracks.length === 0 || !Number.isFinite(availableHeight) || availableHeight <= 0) return null;
  const defaults = tracks.map((track) => TRACK_HEIGHT_DEFAULT[track.kind]);
  const heights = defaults.slice();
  // Reserve 1px per row for borders/subpixel rounding so the vertical scrollbar clears.
  const budget = Math.max(0, Math.floor(availableHeight) - tracks.length);
  const defaultTotal = defaults.reduce((sum, h) => sum + h, 0);
  if (defaultTotal > budget) {
    const minTotal = tracks.length * TRACK_HEIGHT_MIN;
    if (budget <= minTotal) {
      heights.fill(TRACK_HEIGHT_MIN);
    } else {
      let remainingBudget = budget;
      const flex = new Set(tracks.map((_, i) => i));
      while (flex.size > 0) {
        const flexDefaultSum = [...flex].reduce((sum, i) => sum + defaults[i]!, 0);
        let clampedAny = false;
        for (const i of [...flex]) {
          const share = (defaults[i]! / flexDefaultSum) * remainingBudget;
          if (share <= TRACK_HEIGHT_MIN) {
            heights[i] = TRACK_HEIGHT_MIN;
            remainingBudget -= TRACK_HEIGHT_MIN;
            flex.delete(i);
            clampedAny = true;
          }
        }
        if (!clampedAny) {
          for (const i of flex) {
            heights[i] = Math.max(
              TRACK_HEIGHT_MIN,
              Math.floor((defaults[i]! / flexDefaultSum) * remainingBudget),
            );
          }
          break;
        }
      }
    }
  }
  const fitted: Record<string, number> = {};
  for (let i = 0; i < tracks.length; i += 1) {
    fitted[tracks[i]!.id] = clampTrackHeight(heights[i]!);
  }
  return fitted;
}

function readTrackHeights(): Record<string, number> {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(TRACK_HEIGHTS_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [id, value] of Object.entries(raw)) {
      if (typeof value === 'number' && Number.isFinite(value)) out[id] = clampTrackHeight(value);
    }
    return out;
  } catch {
    return {};
  }
}

/** Narrower clips keep their room for moving and trimming; the Inspector still sets fades. */
const FADE_HANDLES_MIN_PX = 60;

const RIPPLE_TRIM_KEY = 'kator.timeline.rippleTrim';

function readRippleTrim(): boolean {
  try {
    return window.localStorage.getItem(RIPPLE_TRIM_KEY) === 'on';
  } catch {
    return false;
  }
}

function writeRippleTrim(on: boolean): void {
  try {
    window.localStorage.setItem(RIPPLE_TRIM_KEY, on ? 'on' : 'off');
  } catch {
    // Storage can be unavailable; the choice still applies for this session.
  }
}

function writeTrackHeights(heights: Record<string, number>): void {
  try {
    window.localStorage.setItem(TRACK_HEIGHTS_KEY, JSON.stringify(heights));
  } catch {
    // Storage can be unavailable (private window); the height still applies for this session.
  }
}

function TrackToggle({
  label,
  pressed,
  disabled,
  tone,
  onPressedChange,
  children,
}: {
  readonly label: string;
  readonly pressed: boolean;
  readonly disabled: boolean;
  readonly tone?: 'warning' | undefined;
  readonly onPressedChange: (pressed: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`kator-track-toggle${tone ? ` kator-track-toggle--${tone}` : ''}`}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      disabled={disabled}
      onClick={() => onPressedChange(!pressed)}
    >
      {children}
    </button>
  );
}

/** A clip's callbacks. One object for the life of the timeline, so it never redraws a clip. */
interface TimelineClipHandlers {
  readonly pointerDown: (event: PointerEvent<HTMLButtonElement>, clip: TimelineClipView) => void;
  readonly pointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly pointerEnd: (event: PointerEvent<HTMLButtonElement>, commit: boolean) => void;
  readonly click: (event: MouseEvent<HTMLButtonElement>, clip: TimelineClipView) => void;
  readonly doubleClick: (clip: TimelineClipView) => void;
  readonly contextMenu: (event: MouseEvent<HTMLElement>, clip: TimelineClipView) => void;
}

/**
 * One clip on a lane. It is positioned as a share of the ruler, and everything it takes from the
 * zoom is a threshold or, for a filmstrip or waveform, a width. A zoom step therefore leaves most
 * clips untouched: no render, and no style for the browser to recalculate.
 */
const TimelineClip = memo(function TimelineClip({
  clip,
  trackKind,
  trackLabel,
  media,
  payload,
  handlers,
  startSeconds,
  durationSeconds,
  rulerSeconds,
  dragging,
  compact,
  tight,
  showDuration,
  drawWidthPx,
  rowHeight,
  decodedPeaks,
  canTrim,
  canMove,
  canFade,
  fades,
  fadeDragging,
  selected,
  linkedSelected,
  diffKind,
  speakerColor,
  lane = 0,
  laneCount = 1,
  ghosted = false,
}: {
  readonly clip: TimelineClipView;
  readonly trackKind: TimelineTrackView['kind'];
  readonly trackLabel: string;
  readonly media: MediaItemView | undefined;
  readonly payload: TimelineMenuPayload;
  readonly handlers: TimelineClipHandlers;
  readonly startSeconds: number;
  readonly durationSeconds: number;
  readonly rulerSeconds: number;
  readonly dragging: boolean;
  readonly compact: boolean;
  /** Too narrow to give up the usual gap to the next clip. */
  readonly tight: boolean;
  readonly showDuration: boolean;
  /** The clip's width for a filmstrip or waveform, and 0 for a clip that draws neither. */
  readonly drawWidthPx: number;
  readonly rowHeight: number;
  readonly decodedPeaks: Float32Array | null | undefined;
  readonly canTrim: boolean;
  readonly canMove: boolean;
  readonly canFade: boolean;
  /** As stored, or as dragged right now. */
  readonly fades: ClipFades | null | undefined;
  readonly fadeDragging: boolean;
  readonly selected: boolean;
  /** Not selected itself, but linked to a clip that is: an edit of that one takes it along. */
  readonly linkedSelected: boolean;
  readonly diffKind: 'added' | 'modified' | 'removed' | undefined;
  readonly lane?: number | undefined;
  readonly laneCount?: number | undefined;
  readonly ghosted?: boolean | undefined;
  readonly speakerColor: ReturnType<typeof speakerColors> extends ReadonlyMap<string, infer C>
    ? C | undefined
    : never;
}) {
  const { t } = useI18n();
  // A subtitle clip too narrow for its text has nothing to draw but itself, and there are often
  // hundreds, so its label, body and edges stay out of the DOM.
  const bare = compact && Boolean(clip.caption);
  const clipClasses = [
    'kator-timeline-clip',
    trackKind !== 'video' ? `kator-timeline-clip--${trackKind}` : '',
    clip.missing ? 'kator-timeline-clip--missing' : '',
  ]
    .filter(Boolean)
    .join(' ');
  // The sound of a video on an audio track is drawn as sound.
  const thumbUrl =
    clip.missing || (trackKind === 'audio' && media?.kind === 'video')
      ? undefined
      : (clip.thumbnailUrl ?? media?.thumbnailUrl);
  const speedLabel = clip.speed ? formatSpeed(clip.speed) : null;
  const barCount = waveformBarCountForWidth(drawWidthPx);
  const sourceDurSec = clip.sourceDuration
    ? rationalTimeToSeconds(clip.sourceDuration)
    : media?.durationSeconds && media.durationSeconds > 0
      ? media.durationSeconds
      : durationSeconds;
  const startRatio =
    clip.sourceIn && sourceDurSec > 0
      ? Math.max(0, Math.min(1, rationalTimeToSeconds(clip.sourceIn) / sourceDurSec))
      : 0;
  const endRatio =
    clip.sourceOut && sourceDurSec > 0
      ? Math.max(
          startRatio + 0.01,
          Math.min(1, rationalTimeToSeconds(clip.sourceOut) / sourceDurSec),
        )
      : Math.max(
          startRatio + 0.01,
          Math.min(
            1,
            startRatio +
              (sourceDurSec > 0 ? (durationSeconds * (clip.speed ?? 1)) / sourceDurSec : 1),
          ),
        );
  const audioWaveformPath =
    trackKind === 'audio' && !clip.missing && !thumbUrl && decodedPeaks
      ? buildWaveformSvgPath(sliceWaveformPeaks(decodedPeaks, startRatio, endRatio, barCount))
      : '';
  const keyframeMarks = keyframeParts(clip);
  const filmstripFrames = filmstripFrameCount(sourceDurSec);
  const embeddedAudioPath =
    trackKind === 'video' && clip.embeddedAudio !== false && !clip.missing && decodedPeaks
      ? buildWaveformSvgPath(sliceWaveformPeaks(decodedPeaks, startRatio, endRatio, barCount))
      : '';

  return (
    <ContextMenuTrigger
      payload={payload}
      onContextMenu={(event) => handlers.contextMenu(event, clip)}
    >
      <button
        type="button"
        className={clipClasses}
        style={
          {
            left: `${String((startSeconds / rulerSeconds) * 100)}%`,
            // Each clip stays within its own time span, with a gap to the next one when there is
            // room. A larger minimum width made a few frames left by a split look overlapped.
            width: `calc(${String((durationSeconds / rulerSeconds) * 100)}% - ${tight ? '0.5' : '2'}px)`,
            minWidth: '1px',
            ...(ghosted ? { opacity: 0, pointerEvents: 'none' } : {}),
            ...(laneCount > 1
              ? {
                  top: `calc(${String(lane)} * 100% / ${String(laneCount)} + 2px)`,
                  bottom: `calc(${String(laneCount - 1 - lane)} * 100% / ${String(laneCount)} + 2px)`,
                }
              : {}),
            ...(speakerColor
              ? { '--kator-track-captions': `var(--kator-speaker-${String(speakerColor)})` }
              : {}),
          } as CSSProperties
        }
        data-speaker={speakerColor ? 'true' : undefined}
        aria-selected={selected}
        data-clip-id={clip.id}
        aria-label={t('timeline.clipAria', {
          label: clip.label,
          track: trackKind === 'captions' ? t('timeline.subtitlesTrack') : trackLabel,
          locked: clip.locked ? t('timeline.clipLockedSuffix') : '',
          missing: clip.missing ? t('timeline.clipMissingSuffix') : '',
          group: clip.group ? t('timeline.clipGroupSuffix') : '',
          linked: clip.linkId ? t('timeline.clipLinkedSuffix') : '',
          speed: speedLabel ? t('timeline.clipSpeedSuffix', { speed: speedLabel }) : '',
        })}
        data-linked-selected={linkedSelected ? 'true' : undefined}
        data-movable={canMove ? 'true' : undefined}
        data-compact={compact ? 'true' : undefined}
        data-proposal-diff={diffKind}
        aria-description={diffKind === 'removed' ? t('timeline.removedInProposal') : undefined}
        title={
          clip.caption?.speaker
            ? `${clip.caption.speaker}: ${clip.label}`
            : compact || clip.caption
              ? clip.label
              : undefined
        }
        data-dragging={dragging ? 'true' : undefined}
        onPointerDown={(event) => handlers.pointerDown(event, clip)}
        onPointerMove={handlers.pointerMove}
        onPointerUp={(event) => handlers.pointerEnd(event, true)}
        onPointerCancel={(event) => handlers.pointerEnd(event, false)}
        onClick={(event) => handlers.click(event, clip)}
        onDoubleClick={() => handlers.doubleClick(clip)}
      >
        {canTrim ? (
          <>
            <span
              className="kator-timeline-clip__handle kator-timeline-clip__handle--start"
              data-trim-edge="start"
              aria-hidden="true"
            />
            <span
              className="kator-timeline-clip__handle kator-timeline-clip__handle--end"
              data-trim-edge="end"
              aria-hidden="true"
            />
          </>
        ) : null}
        {bare ? null : (
          <>
            <span
              className="kator-timeline-clip__edge kator-timeline-clip__edge--left"
              aria-hidden="true"
            />
            <span className="kator-timeline-clip__header">
              {isDrawnShape(clip) ? (
                <ShapesIcon size={12} className="kator-timeline-clip__kind-icon" />
              ) : clip.template ? (
                <TextTIcon size={12} className="kator-timeline-clip__kind-icon" />
              ) : clip.group ? (
                <StackIcon size={12} className="kator-timeline-clip__kind-icon" />
              ) : null}
              <span className="kator-timeline-clip__label">{clip.label}</span>
              {showDuration ? (
                <span className="kator-timeline-clip__duration kator-num">
                  {durationSeconds.toFixed(1)}s
                </span>
              ) : null}
              {clip.locked || clip.missing || clip.linkId || speedLabel ? (
                <span className="kator-timeline-clip__flags">
                  {speedLabel ? (
                    <span
                      className="kator-track-flag kator-timeline-clip__speed kator-num"
                      title={t('timeline.speedTitle', { speed: speedLabel })}
                    >
                      {speedLabel}
                    </span>
                  ) : null}
                  {clip.linkId ? (
                    <span className="kator-track-flag" title={t('timeline.linkedTitle')}>
                      <LinkIcon size={12} />
                    </span>
                  ) : null}
                  {clip.locked ? (
                    <span
                      className="kator-track-flag kator-track-flag--warning"
                      title={t('timeline.locked')}
                    >
                      <LockIcon size={12} />
                      <span className="kator-sr-only">{t('timeline.locked')}</span>
                    </span>
                  ) : null}
                  {clip.missing ? (
                    <StatusBadge
                      tone="danger"
                      icon={<AlertTriangleIcon size={12} />}
                      label={t('timeline.missing')}
                    />
                  ) : null}
                </span>
              ) : null}
            </span>
            {fades?.inMs ? (
              <span
                className="kator-timeline-clip__fade kator-timeline-clip__fade--in"
                style={{ width: fadeWidth(fades.inMs, durationSeconds) }}
                aria-hidden="true"
              />
            ) : null}
            {fades?.outMs ? (
              <span
                className="kator-timeline-clip__fade kator-timeline-clip__fade--out"
                style={{ width: fadeWidth(fades.outMs, durationSeconds) }}
                aria-hidden="true"
              />
            ) : null}
            {keyframeMarks.map((part) => (
              <span
                key={part}
                className="kator-timeline-clip__keyframe"
                style={{ left: `${String(part * 100)}%` }}
                aria-hidden="true"
              />
            ))}
            {canFade
              ? (['in', 'out'] as const).map((edge) => {
                  const ms = (edge === 'in' ? fades?.inMs : fades?.outMs) ?? 0;
                  return (
                    <span
                      key={edge}
                      className={`kator-timeline-clip__fade-handle kator-timeline-clip__fade-handle--${edge}`}
                      style={{
                        [edge === 'in' ? 'left' : 'right']:
                          `clamp(10px, ${fadeWidth(ms, durationSeconds)}, 100% - 10px)`,
                      }}
                      data-fade-edge={edge}
                      title={t(edge === 'in' ? 'timeline.fadeIn' : 'timeline.fadeOut')}
                      aria-hidden="true"
                    >
                      {fadeDragging && ms > 0 ? (
                        <span className="kator-timeline-clip__fade-value kator-num">
                          {(ms / 1000).toFixed(2)}s
                        </span>
                      ) : null}
                    </span>
                  );
                })
              : null}
            <span className="kator-timeline-clip__body" aria-hidden="true">
              {thumbUrl ? (
                <>
                  {media?.filmstripUrl && media.kind === 'video' ? (
                    <Filmstrip
                      url={filmstripSpriteUrl(media.filmstripUrl, filmstripFrames)}
                      frames={filmstripFrames}
                      widthPx={drawWidthPx}
                      // Row minus clip inset (3 + 3), borders (1 + 1), header and audio strip.
                      heightPx={rowHeight - 8 - 16 - (embeddedAudioPath ? 14 : 0)}
                      startRatio={startRatio}
                      endRatio={endRatio}
                      fallbackUrl={thumbUrl}
                    />
                  ) : (
                    <span
                      className="kator-timeline-clip__filmstrip"
                      style={{ backgroundImage: `url("${thumbUrl}")` }}
                    />
                  )}
                  {embeddedAudioPath ? (
                    <span className="kator-timeline-clip__audio-strip">
                      <svg
                        className="kator-timeline-clip__waveform"
                        viewBox={`0 0 ${String((barCount - 1) * WAVEFORM_BAR_PITCH)} 100`}
                        preserveAspectRatio="none"
                      >
                        <path d={embeddedAudioPath} />
                      </svg>
                    </span>
                  ) : null}
                </>
              ) : audioWaveformPath ? (
                <svg
                  className="kator-timeline-clip__waveform"
                  viewBox={`0 0 ${String((barCount - 1) * WAVEFORM_BAR_PITCH)} 100`}
                  preserveAspectRatio="none"
                >
                  <path d={audioWaveformPath} />
                </svg>
              ) : null}
            </span>
            <span
              className="kator-timeline-clip__edge kator-timeline-clip__edge--right"
              aria-hidden="true"
            />
          </>
        )}
      </button>
    </ContextMenuTrigger>
  );
});

/** A speed as a percentage, without needless decimals: 2 → 200%, 1.255 → 125.5%. */
export function formatSpeed(speed: number): string {
  return `${String(Number((speed * 100).toFixed(1)))}%`;
}

const TimelineTracks = memo(function TimelineTracks({
  tracks,
  clipsByTrackId,
  mediaById,
  laneMinWidth,
  rulerSeconds,
  zoomPxPerSecond,
  playheadRef,
  onZoomStep,
  onFitToView,
  selectedClipIdSet,
  orderedClipIds,
  onSelectClip,
  onClearSelection,
  project,
  onSubmitEdit,
  editingDisabled,
  onNotice,
  proposalDiff,
  playheadFrameRef,
  snapping,
  rippleTrim,
  onEditIntent,
  onOpenGroup,
  onFindBeats,
  canPaste,
  mediaDropTrackId,
  trackHeights,
  setTrackHeight,
}: {
  /** Read during a drag or from the menu only, so a moving playhead does not redraw the tracks. */
  readonly playheadFrameRef: { readonly current: number };
  readonly mediaDropTrackId?: string | null | undefined;
  readonly trackHeights: Readonly<Record<string, number>>;
  readonly setTrackHeight: (trackId: string, height: number | null) => void;
  readonly playheadRef: { readonly current: RationalTime };
  readonly snapping: boolean;
  readonly rippleTrim: boolean;
  readonly onEditIntent?: ((intent: EditIntent) => void) | undefined;
  readonly onOpenGroup?: ((groupId: string) => void) | undefined;
  readonly onFindBeats?: ((clipId: string) => void) | undefined;
  readonly canPaste: boolean;
  readonly onNotice: (message: string | null) => void;
  readonly proposalDiff?: TimelineProposalDiff | null | undefined;
  readonly project: WorkspaceProjectView;
  readonly onZoomStep: (delta: number) => void;
  readonly onFitToView: () => void;
  readonly onSubmitEdit: TimelinePanelProps['onSubmitEdit'];
  readonly editingDisabled: boolean;
  readonly tracks: readonly TimelineTrackView[];
  readonly clipsByTrackId: ReadonlyMap<string, readonly TimelineClipView[]>;
  readonly mediaById: ReadonlyMap<string, MediaItemView>;
  readonly laneMinWidth: number;
  readonly rulerSeconds: number;
  readonly zoomPxPerSecond: number;
  readonly selectedClipIdSet: ReadonlySet<string>;
  readonly orderedClipIds: readonly string[];
  readonly onSelectClip: TimelinePanelProps['onSelectClip'];
  readonly onClearSelection?: (() => void) | undefined;
}) {
  const { t, tPlural } = useI18n();
  const laneStyle = useMemo(() => ({ minWidth: `${laneMinWidth}px` }), [laneMinWidth]);
  // Clips are placed in percent of this box, so zooming resizes it and restyles none of them.
  const clipsStyle = useMemo(
    () => ({
      left: `${String(LANE_LEAD_PX)}px`,
      width: `${String(rulerSeconds * zoomPxPerSecond)}px`,
    }),
    [rulerSeconds, zoomPxPerSecond],
  );
  const speakers = useMemo(
    () => speakerColors(project.clips.flatMap((clip) => (clip.caption ? [clip.caption] : []))),
    [project.clips],
  );
  const dragRef = useRef<ClipDragState | null>(null);
  const suppressClickRef = useRef(false);
  useEffect(() => () => dragRef.current?.stopListening(), []);
  // Where the dragged clip is drawn: during the drag, and until the server has answered.
  const [preview, setPreview] = useState<DragPreview | null>(null);
  const [fadeDrag, setFadeDrag] = useState<{
    readonly clipId: string;
    readonly fades: ClipFades;
  } | null>(null);
  const [, setWaveformRevision] = useState(0);
  const canEdit = Boolean(onSubmitEdit) && !editingDisabled;

  const startRowResize = useCallback(
    (event: PointerEvent<HTMLDivElement>, trackId: string, startHeight: number) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const handle = event.currentTarget;
      const startY = event.clientY;
      handle.setPointerCapture(event.pointerId);
      const onMove = (move: globalThis.PointerEvent) =>
        setTrackHeight(trackId, startHeight + move.clientY - startY);
      const onEnd = () => {
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onEnd);
        handle.removeEventListener('pointercancel', onEnd);
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onEnd);
      handle.addEventListener('pointercancel', onEnd);
    },
    [setTrackHeight],
  );

  const toggleTrackFlag = (trackId: string, flag: TrackFlag, value: boolean) => {
    if (!onSubmitEdit || !canEdit) return;
    const plan = planTrackFlag(project, trackId, flag, value);
    if (plan.ok) void onSubmitEdit(plan);
  };

  const waveformPreviewUrls = useMemo(() => {
    const urls = new Set<string>();
    for (const track of tracks) {
      if (track.kind === 'overlay' || track.kind === 'captions') continue;
      for (const clip of clipsByTrackId.get(track.id) ?? []) {
        if (clip.missing) continue;
        const media = mediaById.get(clip.mediaId);
        if (!media || media.kind === 'image' || !media.previewUrl) continue;
        urls.add(media.previewUrl);
      }
    }
    return Array.from(urls);
  }, [tracks, clipsByTrackId, mediaById]);

  // Redraw whenever peaks land while the timeline is mounted, even if the URL list changed in
  // the meantime (grants arriving), or finished loads would wait for an unrelated re-render.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const load = (url: string) => {
      void loadMediaWaveformPeaks(url).then(() => {
        if (mountedRef.current) setWaveformRevision((rev) => rev + 1);
      });
    };
    const fallback: string[] = [];
    for (const url of waveformPreviewUrls) {
      if (getCachedMediaWaveformPeaks(url) !== undefined) continue;
      if (serverPeaksUrl(url)) load(url);
      else fallback.push(url);
    }
    // Decoding a whole file in the browser is slow. Media first shown from a local dev URL is
    // usually replaced by server media within a moment, so wait before falling back to it.
    const timer = fallback.length > 0 ? window.setTimeout(() => fallback.forEach(load), 1500) : 0;
    return () => window.clearTimeout(timer);
  }, [waveformPreviewUrls]);

  const trackRectsRef = useRef<
    readonly { readonly id: string; readonly top: number; readonly bottom: number }[]
  >([]);
  const dragRafRef = useRef(0);
  const dragPointRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  useEffect(
    () => () => {
      if (dragRafRef.current) window.cancelAnimationFrame(dragRafRef.current);
    },
    [],
  );

  const captureTrackRects = () => {
    const lanes = document.querySelectorAll<HTMLElement>('[data-media-drop-track-id]');
    const rects: { id: string; top: number; bottom: number }[] = [];
    for (const lane of lanes) {
      const id = lane.getAttribute('data-media-drop-track-id');
      if (!id) continue;
      const rect = lane.getBoundingClientRect();
      rects.push({ id, top: rect.top, bottom: rect.bottom });
    }
    trackRectsRef.current = rects;
  };

  const trackIdAtPoint = (_clientX: number, clientY: number): string | undefined => {
    const rects = trackRectsRef.current;
    let closestId: string | undefined;
    let closestDist = Number.POSITIVE_INFINITY;
    for (const rect of rects) {
      if (clientY >= rect.top && clientY <= rect.bottom) return rect.id;
      const dist = clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
      if (dist < closestDist) {
        closestDist = dist;
        closestId = rect.id;
      }
    }
    return closestDist <= 12 ? closestId : undefined;
  };

  const planFor = useCallback(
    (drag: ClipDragState, clientX: number, clientY: number): EditPlan => {
      const moved = pixelsToFrames(clientX - drag.originX, zoomPxPerSecond, project);
      const frames = snapping
        ? snapDelta(
            project,
            drag.clipId,
            drag.mode,
            moved,
            pixelsToFrames(SNAP_PX, zoomPxPerSecond, project),
            playheadFrameRef.current,
            drag.mode === 'move'
              ? new Set(withLinkedClips(project, drag.groupIds).map((clip) => clip.id))
              : undefined,
          )
        : moved;
      if (drag.mode === 'move') {
        const trackId = trackIdAtPoint(clientX, clientY);
        return planMoveClips(project, drag.clipId, drag.groupIds, frames, trackId);
      }
      const planTrim = rippleTrim ? planRippleTrim : planTrimEdge;
      return planTrim(project, drag.clipId, drag.mode, frames);
    },
    [project, zoomPxPerSecond, snapping, rippleTrim],
  );

  /** Drags one fade of a clip. Nothing is saved before the drop; Escape cancels. */
  function startFadeDrag(
    event: PointerEvent<HTMLButtonElement>,
    clip: TimelineClipView,
    key: keyof ClipFades,
  ) {
    const element = event.currentTarget;
    const { pointerId, clientX: startX } = event;
    const before = clip.fades ?? { inMs: 0, outMs: 0 };
    const other = key === 'inMs' ? before.outMs : before.inMs;
    const longest = Math.max(
      0,
      Math.min(FADE_MAX_MS, rationalTimeToSeconds(clip.durationTime) * 1000 - other),
    );
    let fades = before;
    const onMove = (move: globalThis.PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      const px = (move.clientX - startX) * (key === 'inMs' ? 1 : -1);
      if (fades === before && Math.abs(px) < DRAG_THRESHOLD_PX) return;
      suppressClickRef.current = true;
      const raw = Math.min(longest, Math.max(0, before[key] + (px / zoomPxPerSecond) * 1000));
      // Within a few pixels of the edge there is no fade, so it is easy to remove.
      const ms = raw * zoomPxPerSecond < DRAG_THRESHOLD_PX * 1000 ? 0 : Math.round(raw / 10) * 10;
      fades = { ...before, [key]: ms };
      setFadeDrag({ clipId: clip.id, fades });
    };
    const finish = (commit: boolean) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown, true);
      if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId);
      const plan = planFades([clip], { [key]: fades[key] });
      if (!commit || fades[key] === before[key] || !plan.ok || !onSubmitEdit) {
        setFadeDrag(null);
        return;
      }
      void onSubmitEdit(plan).finally(() => setFadeDrag(null));
    };
    const onUp = (up: globalThis.PointerEvent) => {
      if (up.pointerId === pointerId) finish(true);
    };
    const onCancel = () => finish(false);
    const onKeyDown = (pressed: globalThis.KeyboardEvent) => {
      if (pressed.key !== 'Escape') return;
      pressed.preventDefault();
      pressed.stopImmediatePropagation();
      finish(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown, true);
    element.setPointerCapture?.(pointerId);
  }

  function handleClipPointerDown(event: PointerEvent<HTMLButtonElement>, clip: TimelineClipView) {
    // A new press starts fresh; a cancelled drag must not swallow this click.
    suppressClickRef.current = false;
    if (!canEdit || event.button !== 0 || preview) return;
    const fadeEdge = (event.target as HTMLElement)
      .closest('[data-fade-edge]')
      ?.getAttribute('data-fade-edge');
    if (fadeEdge) {
      startFadeDrag(event, clip, fadeEdge === 'in' ? 'inMs' : 'outMs');
      return;
    }
    const handle = (event.target as HTMLElement).closest('[data-trim-edge]');
    const edge = handle?.getAttribute('data-trim-edge');
    const mode: DragMode = edge === 'start' || edge === 'end' ? edge : 'move';
    if (mode === 'move' ? isPropertyLocked(clip, 'move') : isPropertyLocked(clip, 'trim')) return;
    if (mode === 'move') captureTrackRects();
    const element = event.currentTarget;
    const pointerId = event.pointerId;
    // Escape cancels a drag in progress: the clip returns to its accepted position and nothing
    // is submitted. Before the pointer moves, Escape keeps its usual meaning.
    const onKeyDown = (key: globalThis.KeyboardEvent) => {
      const drag = dragRef.current;
      if (key.key !== 'Escape' || drag?.pointerId !== pointerId || !drag.moved) return;
      key.preventDefault();
      key.stopImmediatePropagation();
      if (dragRafRef.current) {
        window.cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = 0;
      }
      drag.stopListening();
      dragRef.current = null;
      suppressClickRef.current = true;
      if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId);
      setPreview(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    dragRef.current = {
      clipId: clip.id,
      groupIds: selectedClipIdSet.has(clip.id) ? [...selectedClipIdSet] : [clip.id],
      mode,
      originX: event.clientX,
      originY: event.clientY,
      pointerId,
      moved: false,
      plan: null,
      stopListening: () => window.removeEventListener('keydown', onKeyDown, true),
    };
    element.setPointerCapture?.(pointerId);
  }

  function handleClipPointerMove(event: PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (
      !drag.moved &&
      Math.abs(event.clientX - drag.originX) < DRAG_THRESHOLD_PX &&
      Math.abs(event.clientY - drag.originY) < DRAG_THRESHOLD_PX
    ) {
      return;
    }
    drag.moved = true;
    dragPointRef.current.x = event.clientX;
    dragPointRef.current.y = event.clientY;
    if (dragRafRef.current) return;
    dragRafRef.current = window.requestAnimationFrame(() => {
      dragRafRef.current = 0;
      const active = dragRef.current;
      if (!active || !active.moved) return;
      const plan = planFor(active, dragPointRef.current.x, dragPointRef.current.y);
      active.plan = plan;
      if (plan.ok) {
        const next = dragPreviewOf(project, active.clipId, plan);
        setPreview((prev) =>
          prev &&
          prev.clipId === next.clipId &&
          prev.start === next.start &&
          prev.length === next.length &&
          prev.trackId === next.trackId
            ? prev
            : next,
        );
      } else {
        setPreview((prev) => (prev === null ? null : null));
      }
    });
  }

  function endDrag(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (dragRafRef.current) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = 0;
    }
    drag.stopListening();
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag.moved) return;
    suppressClickRef.current = true;
    const plan = commit ? planFor(drag, event.clientX, event.clientY) : null;
    if (!plan?.ok || !onSubmitEdit) {
      if (plan && !plan.ok && plan.reason !== 'No change.') onNotice(plan.reason);
      setPreview(null);
      return;
    }
    setPreview(dragPreviewOf(project, drag.clipId, plan));
    void onSubmitEdit(plan).finally(() => setPreview(null));
  }

  // The clips get one set of callbacks that reaches whatever this render defined.
  const latestClipHandlers = useRef<TimelineClipHandlers | null>(null);
  latestClipHandlers.current = {
    pointerDown: handleClipPointerDown,
    pointerMove: handleClipPointerMove,
    pointerEnd: endDrag,
    click: (event, clip) => {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }
      onSelectClip(clip.id, getSelectionMode(event), orderedClipIds);
    },
    doubleClick: (clip) => {
      if (clip.group) onOpenGroup?.(clip.id);
    },
    contextMenu: (event, clip) => {
      event.stopPropagation();
      if (!selectedClipIdSet.has(clip.id)) onSelectClip(clip.id, 'replace', orderedClipIds);
    },
  };
  const clipHandlers = useMemo<TimelineClipHandlers>(
    () => ({
      pointerDown: (event, clip) => latestClipHandlers.current?.pointerDown(event, clip),
      pointerMove: (event) => latestClipHandlers.current?.pointerMove(event),
      pointerEnd: (event, commit) => latestClipHandlers.current?.pointerEnd(event, commit),
      click: (event, clip) => latestClipHandlers.current?.click(event, clip),
      doubleClick: (clip) => latestClipHandlers.current?.doubleClick(clip),
      contextMenu: (event, clip) => latestClipHandlers.current?.contextMenu(event, clip),
    }),
    [],
  );

  // One payload object per target for the life of the timeline. ui-sdk compares payloads by
  // reference, and a changed one rechecks every trigger in the menu: with new objects on each
  // render, a zoom step on a project with n clips costs n².
  const menuPayloadsRef = useRef(new Map<string, TimelineMenuPayload>());
  const menuPayload = (kind: TimelineMenuPayload['kind'], id: string): TimelineMenuPayload => {
    const key = `${kind}:${id}`;
    let payload = menuPayloadsRef.current.get(key);
    if (!payload) {
      payload = { kind, id };
      menuPayloadsRef.current.set(key, payload);
    }
    return payload;
  };

  const submitPlan = (plan: EditPlan) => {
    if (!canEdit || !onSubmitEdit) return;
    if (plan.ok) void onSubmitEdit(plan);
    else onNotice(plan.reason);
  };

  const buildMenuItems = (payload: TimelineMenuPayload | null): readonly ContextMenuEntry[] => {
    if (!payload) return [];
    const pasteItem = {
      id: 'paste',
      label: t('timeline.ctx.paste'),
      shortcut: 'Ctrl+V',
      icon: <PasteIcon size={16} />,
      disabled: !canEdit || !canPaste,
      onSelect: () => onEditIntent?.({ kind: 'paste' }),
    };
    if (payload.kind === 'clip') {
      const clip = project.clips.find((item) => item.id === payload.id);
      if (!clip) return [];
      const removeIds = selectedClipIdSet.has(clip.id) ? [...selectedClipIdSet] : [clip.id];
      const media = mediaById.get(clip.mediaId);
      const onPicture = tracks.find((item) => item.id === clip.trackId)?.kind !== 'audio';
      const soundPlan =
        media?.kind !== 'video' || !onPicture
          ? null
          : clip.embeddedAudio !== false
            ? () => planSeparateAudio(project, clip.id)
            : clip.linkId
              ? null
              : () => planRestoreAudio(project, clip.id);
      const dissolve =
        onPicture && !clip.template ? planTransitionType(project, clip.id, 'dissolve') : null;
      const hasBeats = Boolean(onFindBeats && clipBeatsUrl(project, clip));
      const hasGroupEntry =
        Boolean(onEditIntent) && (Boolean(clip.group) || (removeIds.length > 1 && !project.inside));
      const hasLinkEntry = Boolean(clip.linkId) || (removeIds.length > 1 && !clip.caption);
      // Planned again when chosen: the playhead may have moved since the menu opened.
      const action = (intent: Parameters<typeof planEditIntent>[1], clipIds = [clip.id]) => {
        const plan = () => planEditIntent(project, intent, playheadRef.current, clipIds);
        return { disabled: !canEdit || !plan().ok, onSelect: () => submitPlan(plan()) };
      };
      return [
        {
          id: 'split',
          label: t('timeline.ctx.splitAtPlayhead'),
          shortcut: 'S',
          icon: <ScissorsIcon size={16} />,
          ...action({ kind: 'split' }),
        },
        {
          id: 'trim-start',
          label: t('timeline.ctx.trimStart'),
          shortcut: 'Q',
          ...action({ kind: 'trim_to_playhead', edge: 'start' }),
        },
        {
          id: 'trim-end',
          label: t('timeline.ctx.trimEnd'),
          shortcut: 'W',
          ...action({ kind: 'trim_to_playhead', edge: 'end' }),
        },
        ...(clip.caption
          ? []
          : [
              {
                id: 'ripple-trim-start',
                label: t('timeline.ctx.rippleTrimStart'),
                shortcut: 'Shift+Q',
                ...action({ kind: 'trim_to_playhead', edge: 'start', ripple: true }),
              },
              {
                id: 'ripple-trim-end',
                label: t('timeline.ctx.rippleTrimEnd'),
                shortcut: 'Shift+W',
                ...action({ kind: 'trim_to_playhead', edge: 'end', ripple: true }),
              },
            ]),
        { type: 'separator', id: 'sep-clip-1' },
        ...(onEditIntent
          ? [
              {
                id: 'cut',
                label: t('timeline.ctx.cut'),
                shortcut: 'Ctrl+X',
                disabled: action({ kind: 'remove' }, removeIds).disabled,
                onSelect: () => onEditIntent({ kind: 'cut' }),
              },
              {
                id: 'copy',
                label: t('timeline.ctx.copy'),
                shortcut: 'Ctrl+C',
                icon: <CopyIcon size={16} />,
                onSelect: () => onEditIntent({ kind: 'copy' }),
              },
              pasteItem,
              {
                id: 'paste-settings',
                label: t('timeline.ctx.pasteSettings'),
                shortcut: 'Ctrl+Alt+V',
                disabled: !canEdit || !canPaste,
                onSelect: () => onEditIntent({ kind: 'paste_settings' }),
              },
              {
                id: 'duplicate',
                label: t('timeline.ctx.duplicate'),
                shortcut: 'Ctrl+D',
                disabled: !canEdit,
                onSelect: () => onEditIntent({ kind: 'duplicate' }),
              },
              { type: 'separator' as const, id: 'sep-clip-copy' },
            ]
          : []),
        {
          id: 'nudge-left',
          label: t('timeline.ctx.nudgeLeft'),
          shortcut: ',',
          ...action({ kind: 'nudge', frames: -1 }, removeIds),
        },
        {
          id: 'nudge-right',
          label: t('timeline.ctx.nudgeRight'),
          shortcut: '.',
          ...action({ kind: 'nudge', frames: 1 }, removeIds),
        },
        { type: 'separator', id: 'sep-clip-2' },
        ...(onEditIntent && clip.group
          ? [
              {
                id: 'open-group',
                label: t('group.open'),
                icon: <StackIcon size={16} />,
                onSelect: () => onOpenGroup?.(clip.id),
              },
              {
                id: 'ungroup',
                label: t('group.ungroup'),
                shortcut: 'Ctrl+Shift+G',
                disabled: !canEdit || clip.locked,
                onSelect: () => onEditIntent({ kind: 'ungroup' }),
              },
            ]
          : onEditIntent && hasGroupEntry
            ? [
                {
                  id: 'group',
                  label: t('group.make'),
                  shortcut: 'Ctrl+G',
                  icon: <StackIcon size={16} />,
                  // Not greyed out when it cannot be done: the reason says what to change.
                  disabled: !canEdit,
                  onSelect: () => onEditIntent({ kind: 'group' }),
                },
              ]
            : []),
        ...(hasLinkEntry
          ? [
              {
                id: 'toggle-link',
                label: clip.linkId ? t('timeline.ctx.unlink') : t('timeline.ctx.link'),
                shortcut: 'Shift+L',
                icon: clip.linkId ? <UnlinkIcon size={16} /> : <LinkIcon size={16} />,
                ...action({ kind: 'toggle_link' }, clip.linkId ? [clip.id] : removeIds),
              },
            ]
          : []),
        ...(soundPlan
          ? [
              {
                id: 'clip-sound',
                label:
                  clip.embeddedAudio === false
                    ? t('timeline.ctx.useClipSound')
                    : t('timeline.ctx.separateAudio'),
                icon: <AudioWaveformIcon size={16} />,
                disabled: !canEdit || !soundPlan().ok,
                onSelect: () => submitPlan(soundPlan()),
              },
            ]
          : []),
        ...(hasBeats
          ? [
              {
                id: 'beat-markers',
                label: t('timeline.ctx.beatMarkers'),
                icon: <MarkerIcon size={16} />,
                disabled: !canEdit,
                onSelect: () => onFindBeats?.(clip.id),
              },
            ]
          : []),
        ...(onEditIntent && onPicture && media?.kind === 'video'
          ? [
              {
                id: 'freeze-frame',
                label: t('timeline.ctx.freezeFrame'),
                shortcut: 'Shift+F',
                disabled: !canEdit,
                onSelect: () => onEditIntent({ kind: 'freeze_frame' }),
              },
            ]
          : []),
        ...(dissolve
          ? [
              {
                id: 'dissolve',
                label:
                  dissolve?.ok && dissolve.shorterMs
                    ? t('timeline.ctx.dissolveShortens', {
                        seconds: (dissolve.shorterMs / 1000).toFixed(2),
                      })
                    : t('timeline.ctx.dissolve'),
                disabled: !canEdit,
                // Not greyed out when it cannot be done: the reason says what to change.
                onSelect: () => dissolve && submitPlan(dissolve),
              },
            ]
          : []),
        ...(hasLinkEntry || soundPlan || hasBeats || hasGroupEntry || (onPicture && !clip.template)
          ? [{ type: 'separator' as const, id: 'sep-clip-3' }]
          : []),
        {
          id: 'remove',
          label:
            removeIds.length > 1
              ? t('timeline.ctx.removeClips', { count: removeIds.length })
              : t('timeline.ctx.remove'),
          shortcut: 'Del',
          tone: 'danger',
          ...action({ kind: 'remove' }, removeIds),
        },
        {
          id: 'ripple-remove',
          label: t('timeline.ctx.rippleRemove'),
          shortcut: 'Shift+Del',
          icon: <CloseGapIcon size={16} />,
          tone: 'danger',
          ...action({ kind: 'ripple_remove' }, removeIds),
        },
      ];
    }

    if (payload.kind === 'track') {
      const track = tracks.find((item) => item.id === payload.id);
      if (!track) return [];
      const trackClips = clipsByTrackId.get(track.id) ?? [];
      const trackClipIds = trackClips.map((clip) => clip.id);
      const entries: ContextMenuEntry[] = [
        {
          id: 'select-all-on-track',
          label:
            track.kind === 'captions'
              ? t('timeline.ctx.selectAllSubtitles', { count: trackClipIds.length })
              : t('timeline.ctx.selectAllOnTrack', { count: trackClipIds.length }),
          disabled: trackClipIds.length === 0,
          onSelect: () => selectAllOf(onSelectClip, trackClipIds),
        },
        { type: 'separator', id: 'sep-track-select' },
        {
          id: 'toggle-lock',
          label: track.locked ? t('timeline.ctx.unlockTrack') : t('timeline.ctx.lockTrack'),
          icon: track.locked ? <UnlockIcon size={16} /> : <LockIcon size={16} />,
          disabled: !canEdit,
          onSelect: () => toggleTrackFlag(track.id, 'locked', !track.locked),
        },
      ];
      if (track.kind !== 'audio') {
        entries.push({
          id: 'toggle-hide',
          label: track.hidden ? t('timeline.ctx.showTrack') : t('timeline.ctx.hideTrack'),
          icon: track.hidden ? <EyeIcon size={16} /> : <EyeOffIcon size={16} />,
          disabled: !canEdit,
          onSelect: () => toggleTrackFlag(track.id, 'hidden', !track.hidden),
        });
      }
      if (track.kind !== 'overlay' && track.kind !== 'captions') {
        entries.push({
          id: 'toggle-mute',
          label: track.muted ? t('timeline.ctx.unmuteTrack') : t('timeline.ctx.muteTrack'),
          icon: track.muted ? <VolumeIcon size={16} /> : <VolumeXIcon size={16} />,
          disabled: !canEdit,
          onSelect: () => toggleTrackFlag(track.id, 'muted', !track.muted),
        });
      }
      entries.push(
        { type: 'separator', id: 'sep-track-1' },
        {
          id: 'add-video',
          label: t('timeline.addTrack.video'),
          icon: <PlusIcon size={16} />,
          disabled: !canEdit,
          onSelect: () => submitPlan(planAddTrack(project, 'video')),
        },
        {
          id: 'add-audio',
          label: t('timeline.addTrack.audio'),
          icon: <PlusIcon size={16} />,
          disabled: !canEdit,
          onSelect: () => submitPlan(planAddTrack(project, 'audio')),
        },
      );
      if (trackClips.length === 0 && tracks.length > 1 && !track.locked) {
        entries.push(
          { type: 'separator', id: 'sep-track-2' },
          {
            id: 'remove-track',
            label: t('timeline.removeEmptyTrack'),
            tone: 'danger',
            disabled: !canEdit,
            onSelect: () => submitPlan(planRemoveTrack(project, track.id)),
          },
        );
      }
      return entries;
    }

    return [
      ...(onEditIntent ? [pasteItem, { type: 'separator' as const, id: 'sep-lane-paste' }] : []),
      {
        id: 'fit-timeline',
        label: t('timeline.fitTimeline'),
        onSelect: () => onFitToView(),
      },
      {
        id: 'zoom-in',
        label: t('timeline.zoomIn'),
        icon: <ZoomInIcon size={16} />,
        onSelect: () => onZoomStep(12),
      },
      {
        id: 'zoom-out',
        label: t('timeline.zoomOut'),
        icon: <ZoomOutIcon size={16} />,
        onSelect: () => onZoomStep(-12),
      },
      { type: 'separator', id: 'sep-lane-1' },
      {
        id: 'lane-add-video',
        label: t('timeline.addTrack.video'),
        icon: <PlusIcon size={16} />,
        disabled: !canEdit,
        onSelect: () => submitPlan(planAddTrack(project, 'video')),
      },
      {
        id: 'lane-add-audio',
        label: t('timeline.addTrack.audio'),
        icon: <PlusIcon size={16} />,
        disabled: !canEdit,
        onSelect: () => submitPlan(planAddTrack(project, 'audio')),
      },
    ];
  };

  const linkedToSelected = new Set(
    project.clips.flatMap((clip) =>
      clip.linkId && selectedClipIdSet.has(clip.id) ? [clip.linkId] : [],
    ),
  );
  const draggedClip = preview
    ? project.clips.find((clip) => clip.id === preview.clipId)
    : undefined;
  /** Where a clip is drawn during a drag: linked, grouped and rippled clips follow along. */
  const previewOf = (
    clip: TimelineClipView,
  ): { readonly start: number; readonly length: number } | null => {
    if (!preview) return null;
    if (preview.clipId === clip.id) return preview;
    const length = toFrames(clip.durationTime, project);
    if (draggedClip?.linkId && draggedClip.linkId === clip.linkId) {
      return {
        start:
          toFrames(clip.startTime, project) +
          preview.start -
          toFrames(draggedClip.startTime, project),
        length: Math.max(1, length + preview.length - toFrames(draggedClip.durationTime, project)),
      };
    }
    const moved = preview.moved.get(clip.id);
    return moved ? { start: moved.start, length } : null;
  };
  /** The track a clip is drawn on during a drag, when it is not its own. */
  const previewTrackOf = (clip: TimelineClipView): string | undefined => {
    const trackId =
      preview?.clipId === clip.id ? preview.trackId : preview?.moved.get(clip.id)?.trackId;
    return trackId === clip.trackId ? undefined : trackId;
  };

  return (
    <ContextMenuGroup items={buildMenuItems}>
      {tracks.map((track) => {
        const baseTrackClips = clipsByTrackId.get(track.id) ?? [];
        const arriving = preview
          ? project.clips.filter((clip) => previewTrackOf(clip) === track.id)
          : [];
        const trackClips = arriving.length ? baseTrackClips.concat(arriving) : baseTrackClips;
        // A clip drawn on another track stays here unseen, so the drag keeps its pointer.
        const isGhosted = (clip: TimelineClipView) =>
          clip.trackId === track.id && previewTrackOf(clip) !== undefined;
        const parsedLabel = splitTrackLabel(track.label, track.id, track.kind, t);
        const clipBounds = trackClips.map((clip) => {
          const clipPreview = previewOf(clip);
          const startSeconds = clipPreview
            ? (clipPreview.start * project.fpsDenominator) / project.fpsNumerator
            : rationalTimeToSeconds(clip.startTime);
          const durationSeconds = clipPreview
            ? (clipPreview.length * project.fpsDenominator) / project.fpsNumerator
            : rationalTimeToSeconds(clip.durationTime);
          return { clip, clipPreview, startSeconds, durationSeconds };
        });
        const visibleBounds = clipBounds.filter(({ clip }) => !isGhosted(clip));
        const laneById = new Map<string, number>();
        const laneEnds: number[] = [];
        if (visibleBounds.length > 1) {
          const sorted = [...visibleBounds].sort(
            (a, b) => a.startSeconds - b.startSeconds || a.durationSeconds - b.durationSeconds,
          );
          for (const item of sorted) {
            const end = item.startSeconds + item.durationSeconds;
            let lane = laneEnds.findIndex((laneEnd) => laneEnd <= item.startSeconds + 1e-6);
            if (lane === -1) {
              lane = laneEnds.length;
              laneEnds.push(end);
            } else {
              laneEnds[lane] = end;
            }
            laneById.set(item.clip.id, lane);
          }
        } else if (visibleBounds[0]) {
          laneById.set(visibleBounds[0].clip.id, 0);
        }
        const laneCount = Math.max(1, laneEnds.length);
        const baseRowHeight = trackHeights[track.id] ?? TRACK_HEIGHT_DEFAULT[track.kind];
        const rowHeight =
          laneCount > 1
            ? Math.max(baseRowHeight, laneCount * Math.max(28, Math.round(baseRowHeight * 0.72)))
            : baseRowHeight;
        return (
          <div
            key={track.id}
            className={`kator-timeline-track-row kator-timeline-track-row--${track.kind}`}
            style={{ height: `${String(rowHeight)}px` }}
            data-muted={track.muted ? 'true' : undefined}
            data-hidden={track.hidden ? 'true' : undefined}
          >
            <ContextMenuTrigger
              payload={menuPayload('track', track.id)}
              onContextMenu={(event) => event.stopPropagation()}
            >
              <div
                className="kator-timeline-track-header"
                data-locked={track.locked ? 'true' : undefined}
              >
                <span
                  className="kator-track-badge"
                  title={`${track.kind === 'captions' ? t('timeline.subtitlesTrack') : parsedLabel.name} · ${tPlural('timeline.clipCount', trackClips.length)}`}
                >
                  {parsedLabel.code}
                </span>
                <div className="kator-timeline-track-header__toggles">
                  <TrackToggle
                    label={t('timeline.lockTrack', { code: parsedLabel.code })}
                    pressed={track.locked}
                    disabled={!canEdit}
                    tone="warning"
                    onPressedChange={(next) => toggleTrackFlag(track.id, 'locked', next)}
                  >
                    {track.locked ? <LockIcon size={12} /> : <UnlockIcon size={12} />}
                  </TrackToggle>
                  {track.kind !== 'audio' ? (
                    <TrackToggle
                      label={t('timeline.hideTrack', { code: parsedLabel.code })}
                      pressed={Boolean(track.hidden)}
                      disabled={!canEdit}
                      onPressedChange={(next) => toggleTrackFlag(track.id, 'hidden', next)}
                    >
                      {track.hidden ? <EyeOffIcon size={12} /> : <EyeIcon size={12} />}
                    </TrackToggle>
                  ) : (
                    <span className="kator-track-toggle-gap" />
                  )}
                  {track.kind !== 'overlay' && track.kind !== 'captions' ? (
                    <TrackToggle
                      label={t('timeline.muteTrack', { code: parsedLabel.code })}
                      pressed={track.muted}
                      disabled={!canEdit}
                      onPressedChange={(next) => toggleTrackFlag(track.id, 'muted', next)}
                    >
                      {track.muted ? <VolumeXIcon size={12} /> : <VolumeIcon size={12} />}
                    </TrackToggle>
                  ) : (
                    <span className="kator-track-toggle-gap" />
                  )}
                  {trackClips.length === 0 && tracks.length > 1 && !track.locked ? (
                    <button
                      type="button"
                      className="kator-track-toggle"
                      aria-label={t('timeline.removeEmptyTrackAria', { code: parsedLabel.code })}
                      title={t('timeline.removeEmptyTrackTitle')}
                      disabled={!canEdit}
                      onClick={() => {
                        const plan = planRemoveTrack(project, track.id);
                        if (plan.ok) void onSubmitEdit?.(plan);
                        else onNotice(plan.reason);
                      }}
                    >
                      <CloseIcon size={12} />
                    </button>
                  ) : (
                    <span className="kator-track-toggle-gap" />
                  )}
                </div>
                <div
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label={t('timeline.resizeTrackAria', { code: parsedLabel.code })}
                  aria-valuemin={TRACK_HEIGHT_MIN}
                  aria-valuemax={TRACK_HEIGHT_MAX}
                  aria-valuenow={rowHeight}
                  tabIndex={0}
                  title={t('timeline.resizeTrackTitle')}
                  className="kator-timeline-track-resize"
                  onPointerDown={(event) => startRowResize(event, track.id, rowHeight)}
                  onDoubleClick={() => setTrackHeight(track.id, null)}
                  onKeyDown={(event) => {
                    const step = event.shiftKey ? 24 : 8;
                    if (event.key === 'ArrowUp') setTrackHeight(track.id, rowHeight - step);
                    else if (event.key === 'ArrowDown') setTrackHeight(track.id, rowHeight + step);
                    else if (event.key === 'Home') setTrackHeight(track.id, null);
                    else return;
                    event.preventDefault();
                  }}
                />
              </div>
            </ContextMenuTrigger>
            <ContextMenuTrigger payload={menuPayload('lane', track.id)}>
              <div
                className="kator-timeline-track-lane"
                style={laneStyle}
                data-media-drop-track-id={track.id}
                data-drop-target={mediaDropTrackId === track.id ? 'true' : undefined}
                onClick={(event) => {
                  if (event.target === event.currentTarget) {
                    if (onClearSelection) onClearSelection();
                    else onSelectClip(undefined, 'clear', orderedClipIds);
                  }
                }}
              >
                <div className="kator-timeline-track-clips" style={clipsStyle}>
                  {clipBounds.map(({ clip, clipPreview, startSeconds, durationSeconds }) => {
                    const spanPx = durationSeconds * zoomPxPerSecond;
                    const tight = spanPx < 6;
                    const widthPx = tight ? Math.max(1, spanPx - 0.5) : spanPx - 2;
                    const media = mediaById.get(clip.mediaId);
                    const decodedPeaks =
                      !clip.missing && media?.previewUrl && media.kind !== 'image'
                        ? getCachedMediaWaveformPeaks(media.previewUrl)
                        : undefined;
                    const drawsToWidth =
                      !clip.missing &&
                      (Boolean(decodedPeaks) ||
                        Boolean(media?.filmstripUrl && media.kind === 'video'));
                    return (
                      <TimelineClip
                        key={clip.id}
                        clip={clip}
                        trackKind={track.kind}
                        trackLabel={track.label}
                        media={media}
                        payload={menuPayload('clip', clip.id)}
                        handlers={clipHandlers}
                        startSeconds={startSeconds}
                        durationSeconds={durationSeconds}
                        rulerSeconds={rulerSeconds}
                        dragging={Boolean(clipPreview)}
                        compact={widthPx < COMPACT_CLIP_PX}
                        tight={tight}
                        // Room for the name comes first: the link and speed marks take the length's place.
                        showDuration={
                          widthPx >= 72 + (clip.linkId ? 24 : 0) + (clip.speed ? 48 : 0) &&
                          !clip.caption
                        }
                        drawWidthPx={drawsToWidth ? widthPx : 0}
                        rowHeight={rowHeight}
                        decodedPeaks={decodedPeaks}
                        canTrim={canEdit && !isPropertyLocked(clip, 'trim')}
                        canMove={canEdit && !isPropertyLocked(clip, 'move')}
                        canFade={
                          canEdit &&
                          !clip.locked &&
                          !clip.caption &&
                          !clip.template &&
                          widthPx >= FADE_HANDLES_MIN_PX &&
                          selectedClipIdSet.has(clip.id)
                        }
                        fades={fadeDrag?.clipId === clip.id ? fadeDrag.fades : clip.fades}
                        fadeDragging={fadeDrag?.clipId === clip.id}
                        selected={selectedClipIdSet.has(clip.id)}
                        linkedSelected={Boolean(
                          clip.linkId &&
                          linkedToSelected.has(clip.linkId) &&
                          !selectedClipIdSet.has(clip.id),
                        )}
                        ghosted={isGhosted(clip)}
                        lane={laneById.get(clip.id) ?? 0}
                        laneCount={laneCount}
                        diffKind={
                          proposalDiff?.addedIds.has(clip.id)
                            ? 'added'
                            : proposalDiff?.modifiedIds.has(clip.id)
                              ? 'modified'
                              : proposalDiff?.removedIds?.has(clip.id)
                                ? 'removed'
                                : undefined
                        }
                        speakerColor={speakers.get(clip.caption?.speaker ?? '')}
                      />
                    );
                  })}
                </div>
              </div>
            </ContextMenuTrigger>
          </div>
        );
      })}
    </ContextMenuGroup>
  );
});

const ADDABLE_TRACKS = [
  { kind: 'video', labelKey: 'timeline.addTrackKind.video' },
  { kind: 'audio', labelKey: 'timeline.addTrackKind.audio' },
  { kind: 'overlay', labelKey: 'timeline.addTrackKind.overlay' },
] as const;

/** Memoized, like the toggle below: the panel redraws on every playback frame. */
const AddTrackMenu = memo(function AddTrackMenu({
  project,
  disabled,
  onSubmitEdit,
}: {
  readonly project: WorkspaceProjectView;
  readonly disabled: boolean;
  readonly onSubmitEdit: (plan: PlannedEdit) => Promise<unknown> | void;
}) {
  const { t } = useI18n();
  return (
    <DropdownMenu
      ariaLabel={t('timeline.addTrack')}
      title={t('timeline.addTrack')}
      variant="ghost"
      size="sm"
      side="top"
      align="start"
      disabled={disabled}
      triggerClassName="kator-btn--icon"
      triggerLabel={<PlusIcon size={16} />}
      items={ADDABLE_TRACKS.map((item) => ({
        id: item.kind,
        label: t(item.labelKey),
        onSelect: () => void onSubmitEdit(planAddTrack(project, item.kind)),
      }))}
    />
  );
});

const SnapToggle = memo(function SnapToggle({
  on,
  onChange,
}: {
  readonly on: boolean;
  readonly onChange: (update: (on: boolean) => boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <ToggleButton
      size="sm"
      variant="ghost"
      className="kator-btn--icon kator-timeline-toggle"
      pressed={on}
      aria-label={t('timeline.snappingAria')}
      title={t('timeline.snappingTitle')}
      onClick={() => onChange((current) => !current)}
    >
      <MagnetIcon size={16} />
    </ToggleButton>
  );
});

const RippleTrimToggle = memo(function RippleTrimToggle({
  on,
  onChange,
}: {
  readonly on: boolean;
  readonly onChange: (update: (on: boolean) => boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <ToggleButton
      size="sm"
      variant="ghost"
      className="kator-btn--icon kator-timeline-toggle"
      pressed={on}
      aria-label={t('timeline.rippleTrimAria')}
      title={t('timeline.rippleTrimTitle')}
      onClick={() => onChange((current) => !current)}
    >
      <RippleTrimIcon size={16} />
    </ToggleButton>
  );
});

/** Full-width frame-aware timeline delegating rational time math to @kator/core. */
export const TimelinePanel = memo(function TimelinePanel({
  project,
  agentRenderedClips = NO_RENDERED_CLIPS,
  playingRenderedClipId,
  onPlayRenderedClip,
  height,
  zoomPxPerSecond,
  playhead,
  playbackClock,
  isPlaying = false,
  selectedClipIds,
  proposalDiff,
  proposalPreview,
  onZoomStep,
  onZoomChange,
  onZoomReset,
  onSeekTime,
  onSelectClip,
  onClearSelection,
  onSubmitEdit,
  onSubmitTitleWithWhoosh,
  onSubmitMotionSequence,
  editingDisabled = false,
  onEditIntent,
  onOpenGroup,
  onCloseGroup,
  onFindBeats,
  openMarkerId = null,
  onOpenMarkerChange,
  canPaste = false,
  mediaDropTrackId = null,
  notice = null,
  onDismissNotice,
}: TimelinePanelProps) {
  const { t, tPlural } = useI18n();
  const [dropNotice, setDropNotice] = useState<string | null>(null);
  const [titleComposerOpen, setTitleComposerOpen] = useState(false);
  const [motionComposerOpen, setMotionComposerOpen] = useState(false);
  useEffect(() => {
    setTitleComposerOpen(false);
    setMotionComposerOpen(false);
    setDropNotice(null);
  }, [project?.projectId]);
  const [snapping, setSnapping] = useState(true);
  const [rippleTrim, setRippleTrim] = useState(readRippleTrim);
  useEffect(() => writeRippleTrim(rippleTrim), [rippleTrim]);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const following = Boolean(playbackClock && (isPlaying || isScrubbing));
  const playheadRef = useRef(playhead);
  playheadRef.current = following && playbackClock ? playbackClock.get() : playhead;
  const playheadFrameRef = useRef(0);
  playheadFrameRef.current = project ? toFrames(playheadRef.current, project) : 0;
  const playheadMarkerRefs = useRef<(HTMLDivElement | null)[]>([null, null, null]);
  const openGroupName = project?.inside?.film.clips.find(
    (clip) => clip.id === project.inside?.groupId,
  )?.label;
  const rows = useMemo(() => timelineRows(project?.tracks ?? []), [project?.tracks]);
  // Shift-click ranges run the way the rows read: top to bottom.
  const orderedClipIds = useMemo(() => {
    const row = new Map(rows.map((track, index) => [track.id, index]));
    return [...(project?.clips ?? [])]
      .sort((a, b) => (row.get(a.trackId) ?? 0) - (row.get(b.trackId) ?? 0))
      .map((clip) => clip.id);
  }, [project?.clips, rows]);
  const mediaById = useMemo(
    () => new Map((project?.media ?? []).map((item) => [item.id, item])),
    [project],
  );
  const clipsByTrackId = useMemo(() => {
    const grouped = new Map<string, TimelineClipView[]>();
    if (!project) return grouped;
    for (const clip of project.clips) {
      const existing = grouped.get(clip.trackId);
      if (existing) {
        existing.push(clip);
      } else {
        grouped.set(clip.trackId, [clip]);
      }
    }
    return grouped;
  }, [project]);
  const selectedClipIdSet = useMemo(() => new Set(selectedClipIds), [selectedClipIds]);
  // The same rule as the planner: one linked group can be unlinked, anything else linked.
  const selectionLinked = useMemo(() => {
    const links = new Set(
      (project?.clips ?? [])
        .filter((clip) => selectedClipIdSet.has(clip.id))
        .map((clip) => clip.linkId),
    );
    return links.size === 1 && !links.has(undefined);
  }, [project?.clips, selectedClipIdSet]);
  const durationSeconds = useMemo(
    () => rationalTimeToSeconds(getProjectDuration(project)),
    [project],
  );
  const playheadSeconds = rationalTimeToSeconds(playhead);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [bodyWidth, setBodyWidth] = useState(0);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return undefined;
    const measure = () => setBodyWidth(body.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, []);
  const renderedSeconds = agentRenderedClips.reduce((total, clip) => total + clip.seconds, 0);
  const rulerSeconds = computeRulerSeconds(
    Math.max(durationSeconds, renderedSeconds),
    zoomPxPerSecond,
    bodyWidth,
  );
  // Rows stretch to the ruler. Their own size does not depend on the panel's, so that resizing
  // it does not draw every clip again.
  const tracksSeconds = durationSeconds > 0 ? durationSeconds : 1;
  const tracksMinWidth = tracksSeconds * zoomPxPerSecond + LANE_LEAD_PX * 2;
  const { majorStep, tickStep } = computeRulerIntervals(zoomPxPerSecond);
  const laneMinWidth = rulerSeconds * zoomPxPerSecond + LANE_LEAD_PX * 2;
  const playheadPx = Math.max(0, playheadSeconds * zoomPxPerSecond) + LANE_LEAD_PX;
  const fpsNumerator = project?.fpsNumerator ?? 30000;
  const fpsDenominator = project?.fpsDenominator ?? 1001;
  // Rubber-band selection: dragging across empty lane space selects every clip the box touches.
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const marqueeRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    readonly base: readonly string[];
    active: boolean;
    lastKey: string;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const [marquee, setMarquee] = useState<{
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  } | null>(null);

  const handleMarqueePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || !project) return;
      const target = event.target as HTMLElement;
      const onEmptyLane =
        target === event.currentTarget ||
        (target.closest('.kator-timeline-track-lane') !== null &&
          target.closest('[data-clip-id]') === null);
      if (!onEmptyLane) return;
      marqueeRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        base: event.shiftKey || event.ctrlKey || event.metaKey ? selectedClipIds : [],
        active: false,
        lastKey: '',
      };
    },
    [project, selectedClipIds],
  );

  const handleMarqueePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const state = marqueeRef.current;
      const canvas = canvasRef.current;
      if (!state || state.pointerId !== event.pointerId || !canvas) return;
      if (
        !state.active &&
        Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < 4
      )
        return;
      if (!state.active) {
        state.active = true;
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch {
          // Capture is a convenience; the drag still works while the pointer stays over the timeline.
        }
      }
      const box = {
        left: Math.min(state.startX, event.clientX),
        right: Math.max(state.startX, event.clientX),
        top: Math.min(state.startY, event.clientY),
        bottom: Math.max(state.startY, event.clientY),
      };
      const origin = canvas.getBoundingClientRect();
      setMarquee({
        left: box.left - origin.left,
        top: box.top - origin.top,
        width: box.right - box.left,
        height: box.bottom - box.top,
      });
      const hits: string[] = [];
      canvas.querySelectorAll<HTMLElement>('[data-clip-id]').forEach((element) => {
        const rect = element.getBoundingClientRect();
        if (
          rect.right >= box.left &&
          rect.left <= box.right &&
          rect.bottom >= box.top &&
          rect.top <= box.bottom
        ) {
          hits.push(element.dataset.clipId!);
        }
      });
      const ids = [...new Set([...state.base, ...hits])];
      const key = ids.join('|');
      if (key === state.lastKey) return;
      state.lastKey = key;
      if (ids.length === 0) onSelectClip(undefined, 'clear', orderedClipIds);
      else selectAllOf(onSelectClip, ids);
    },
    [onSelectClip, orderedClipIds],
  );

  const endMarquee = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const state = marqueeRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    marqueeRef.current = null;
    if (state.active) {
      // The click that ends a drag must not clear the selection the drag just made.
      suppressClickRef.current = true;
      setMarquee(null);
      try {
        canvasRef.current?.releasePointerCapture(event.pointerId);
      } catch {
        // Nothing was captured.
      }
    }
  }, []);
  const hoverGuideRef = useRef<HTMLDivElement | null>(null);
  const scrubRef = useRef<{
    active: boolean;
    rect: DOMRect | null;
    pendingX: number | null;
    rafId: number;
  }>({ active: false, rect: null, pendingX: null, rafId: 0 });
  const zoomRef = useRef(zoomPxPerSecond);
  zoomRef.current = zoomPxPerSecond;

  const followPlayhead = useCallback((time: RationalTime) => {
    const body = bodyRef.current;
    if (!body || scrubRef.current.active) return;
    const zoom = zoomRef.current;
    const playheadX =
      TRACK_HEADER_WIDTH + Math.max(0, rationalTimeToSeconds(time) * zoom) + LANE_LEAD_PX;
    const next = computePlayheadFollowScrollLeft({
      playheadX,
      scrollLeft: body.scrollLeft,
      clientWidth: body.clientWidth,
      scrollWidth: body.scrollWidth,
    });
    if (next !== body.scrollLeft) body.scrollLeft = next;
  }, []);

  // A moved playhead scrolls the timeline horizontally only when it leaves the visible time area.
  useLayoutEffect(() => {
    followPlayhead(playhead);
  }, [playhead, followPlayhead]);

  // During playback the markers and horizontal follow move directly; the timeline renders again
  // only when it stops.
  usePlaybackTicks(playbackClock, following, (time) => {
    playheadRef.current = time;
    playheadFrameRef.current = project ? toFrames(time, project) : 0;
    // Read scroll geometry before writing marker transforms to avoid forced reflows every frame.
    followPlayhead(time);
    const px = Math.max(0, rationalTimeToSeconds(time) * zoomPxPerSecond) + LANE_LEAD_PX;
    const transform = `translate3d(${String(px)}px, 0, 0)`;
    for (const marker of playheadMarkerRefs.current) {
      if (marker) marker.style.transform = transform;
    }
  });

  const [trackHeights, setTrackHeights] = useState<Record<string, number>>(readTrackHeights);

  // Row height is a per-viewer layout preference: it never touches the project.
  const setTrackHeight = useCallback((trackId: string, height: number | null) => {
    setTrackHeights((prev) => {
      const next = { ...prev };
      if (height === null) delete next[trackId];
      else next[trackId] = clampTrackHeight(height);
      writeTrackHeights(next);
      return next;
    });
  }, []);

  const handleFitToView = useCallback(() => {
    const body = bodyRef.current;
    const width = body?.clientWidth ?? 0;
    setBodyWidth(width);
    const fitted = computeFitTimelineZoom(durationSeconds, width);
    if (fitted !== null) {
      onZoomChange(fitted);
    } else {
      onZoomReset();
    }
    if (body && rows.length > 0) {
      const ruler = body.querySelector<HTMLElement>('.kator-timeline-ruler');
      const availableHeight = body.clientHeight - (ruler?.offsetHeight ?? 29);
      const fittedHeights = computeFitTrackHeights(rows, availableHeight);
      if (fittedHeights) {
        setTrackHeights((prev) => {
          const next = { ...prev, ...fittedHeights };
          writeTrackHeights(next);
          return next;
        });
        body.scrollTop = 0;
      }
    }
  }, [durationSeconds, onZoomChange, onZoomReset, rows]);

  function seekFromClientX(clientX: number, rect: DOMRect, intent: SeekIntent = 'commit') {
    if (!project) return;
    const offsetPx = Math.max(0, clientX - rect.left - LANE_LEAD_PX);
    const rawSeconds = offsetPx / zoomPxPerSecond;
    const clampedSeconds = durationSeconds > 0 ? Math.min(rawSeconds, durationSeconds) : 0;
    onSeekTime(
      secondsToRationalTime(clampedSeconds, fpsNumerator, fpsDenominator, 'round'),
      intent,
    );
  }

  function handleRulerPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !project) return;
    event.preventDefault();
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      isTextEntryTarget(active) &&
      !active.closest('[aria-modal="true"], dialog, [role="dialog"]')
    ) {
      bodyRef.current?.focus({ preventScroll: true });
    }
    const rect = event.currentTarget.getBoundingClientRect();
    scrubRef.current.active = true;
    scrubRef.current.rect = rect;
    scrubRef.current.pendingX = null;
    if (hoverGuideRef.current) {
      hoverGuideRef.current.style.opacity = '0';
    }
    setIsScrubbing(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    seekFromClientX(event.clientX, rect, 'scrub');
  }

  function handleRulerPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!scrubRef.current.active || !scrubRef.current.rect) {
      if (!project || !hoverGuideRef.current) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const x = Math.max(LANE_LEAD_PX, event.clientX - rect.left);
      hoverGuideRef.current.style.transform = `translate3d(${x}px, 0, 0)`;
      hoverGuideRef.current.style.opacity = '1';
      return;
    }
    scrubRef.current.pendingX = event.clientX;
    if (scrubRef.current.rafId === 0 && typeof window !== 'undefined') {
      scrubRef.current.rafId = window.requestAnimationFrame(() => {
        scrubRef.current.rafId = 0;
        const x = scrubRef.current.pendingX;
        const rect = scrubRef.current.rect;
        scrubRef.current.pendingX = null;
        if (x !== null && rect) {
          seekFromClientX(x, rect, 'scrub');
        }
      });
    }
  }

  function handleRulerPointerUp(event: PointerEvent<HTMLDivElement>) {
    if (!scrubRef.current.active) return;
    if (scrubRef.current.rafId !== 0 && typeof window !== 'undefined') {
      window.cancelAnimationFrame(scrubRef.current.rafId);
      scrubRef.current.rafId = 0;
    }
    const pendingX = scrubRef.current.pendingX;
    const rect = scrubRef.current.rect;
    scrubRef.current.active = false;
    scrubRef.current.pendingX = null;
    scrubRef.current.rect = null;
    setIsScrubbing(false);
    if (rect) {
      // Always flush the exact final target with 'commit' intent even when no rAF is pending.
      seekFromClientX(pendingX ?? event.clientX, rect, 'commit');
    }
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  return (
    <section
      className="kator-timeline-region"
      style={height !== undefined ? { height: `${height}px` } : undefined}
      aria-label={t('timeline.aria')}
      data-agent-confirm="Edits the timeline, tracks, clips, or text overlays"
    >
      <div className="kator-timeline-toolbar">
        <h2 className="kator-sr-only">{t('timeline.aria')}</h2>
        <div
          className="kator-timeline-toolbar__group"
          role="toolbar"
          aria-label={t('timeline.editToolsAria')}
        >
          {onSubmitEdit && project ? (
            <AddTrackMenu
              project={project}
              disabled={editingDisabled}
              onSubmitEdit={onSubmitEdit}
            />
          ) : null}
          {onEditIntent ? (
            <Button
              size="sm"
              variant="ghost"
              className="kator-btn--icon"
              aria-label={t('timeline.splitAria')}
              title={t('timeline.splitTitle')}
              disabled={!project || editingDisabled}
              onClick={() => onEditIntent({ kind: 'split' })}
            >
              <ScissorsIcon size={16} />
            </Button>
          ) : null}
          {onEditIntent ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                className="kator-btn--icon"
                aria-label={t('timeline.rippleDeleteAria')}
                title={t('timeline.rippleDeleteTitle')}
                disabled={!project || editingDisabled || selectedClipIds.length === 0}
                onClick={() => onEditIntent({ kind: 'ripple_remove' })}
              >
                <CloseGapIcon size={16} />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="kator-btn--icon"
                aria-label={selectionLinked ? t('timeline.unlinkAria') : t('timeline.linkAria')}
                title={selectionLinked ? t('timeline.unlinkTitle') : t('timeline.linkTitle')}
                disabled={
                  !project || editingDisabled || (!selectionLinked && selectedClipIds.length < 2)
                }
                onClick={() => onEditIntent({ kind: 'toggle_link' })}
              >
                {selectionLinked ? <UnlinkIcon size={16} /> : <LinkIcon size={16} />}
              </Button>
            </>
          ) : null}
          {onEditIntent ? (
            <Button
              size="sm"
              variant="ghost"
              className="kator-btn--icon"
              aria-label={t('timeline.addMarkerAria')}
              title={t('timeline.addMarkerTitle')}
              disabled={!project || editingDisabled}
              onClick={() => onEditIntent({ kind: 'add_marker' })}
            >
              <MarkerIcon size={16} />
            </Button>
          ) : null}
          {onSubmitEdit ? (
            <Popover
              id="kator-timeline-title-popover"
              open={titleComposerOpen && Boolean(project)}
              onOpenChange={setTitleComposerOpen}
              triggerLabel={<TextTIcon size={16} />}
              triggerClassName="kator-btn--icon"
              triggerAriaLabel={t('right.addTitle')}
              triggerTitle={t('timeline.addTitleTitle')}
              triggerDisabled={!project || editingDisabled}
              ariaLabel={t('right.addTitle')}
              side="top"
            >
              {project ? (
                <TemplateComposer
                  key={project.projectId}
                  project={project}
                  frame={playheadFrameRef.current}
                  submitLabel={t('timeline.insertAtPlayhead')}
                  onSubmitEdit={onSubmitEdit}
                  onSubmitWithWhoosh={onSubmitTitleWithWhoosh}
                  onCancel={() => setTitleComposerOpen(false)}
                  disabled={editingDisabled}
                />
              ) : null}
            </Popover>
          ) : null}
          {onSubmitMotionSequence ? (
            <Popover
              id="kator-timeline-motion-popover"
              open={motionComposerOpen && Boolean(project)}
              onOpenChange={setMotionComposerOpen}
              triggerLabel={<CubeIcon size={16} />}
              triggerClassName="kator-btn--icon"
              triggerAriaLabel={t('timeline.addMotionAria')}
              triggerTitle={t('timeline.addMotionTitle')}
              triggerDisabled={!project || editingDisabled}
              ariaLabel={t('timeline.addMotionAria')}
              width={320}
              side="top"
            >
              {project ? (
                <MotionComposer
                  key={project.projectId}
                  project={project}
                  startSeconds={
                    project.fpsNumerator > 0
                      ? (playheadFrameRef.current * project.fpsDenominator) / project.fpsNumerator
                      : 0
                  }
                  submitLabel={t('motion.addAtPlayhead')}
                  onSubmitMotionSequence={onSubmitMotionSequence}
                  onCancel={() => setMotionComposerOpen(false)}
                  disabled={editingDisabled}
                />
              ) : null}
            </Popover>
          ) : null}
          <SnapToggle on={snapping} onChange={setSnapping} />
          <RippleTrimToggle on={rippleTrim} onChange={setRippleTrim} />
          <span className="kator-num kator-timeline-toolbar__summary">
            {project
              ? `${formatTimebaseLabel(project.fpsNumerator, project.fpsDenominator)} · ${formatRulerTime(Math.round(durationSeconds))} · ${tPlural('timeline.clipCount', project.clips.length)}`
              : t('media.noProject')}
          </span>
          {proposalDiff && proposalPreview?.mode !== 'before' ? (
            <StatusBadge
              tone="info"
              label={t(
                proposalPreview?.live ? 'timeline.liveAgentPreview' : 'timeline.previewingProposal',
              )}
            />
          ) : null}
          {proposalPreview ? (
            <Segmented
              size="sm"
              fit="content"
              ariaLabel={t('review.previewComparisonAria')}
              value={proposalPreview.mode}
              options={[
                { value: 'before', label: t('review.previewBefore') },
                { value: 'after', label: t('review.previewAfter') },
              ]}
              onChange={proposalPreview.onModeChange}
            />
          ) : null}
          {proposalPreview?.onStepChange && (proposalPreview.changeCount ?? 0) >= 2 ? (
            <div
              className="kator-timeline-proposal-stepper"
              role="group"
              aria-label={t('timeline.changeStepperAria')}
            >
              <IconButton
                size="sm"
                variant="ghost"
                aria-label={t('timeline.prevChangeAria')}
                title={t('timeline.prevChangeAria')}
                onClick={() => proposalPreview.onStepChange?.(-1)}
              >
                <ChevronLeftIcon size={16} />
              </IconButton>
              <span className="kator-num kator-timeline-proposal-stepper__count">
                {t('timeline.changeOf', {
                  current: (proposalPreview.changeIndex ?? 0) + 1,
                  total: proposalPreview.changeCount ?? 0,
                })}
              </span>
              <IconButton
                size="sm"
                variant="ghost"
                aria-label={t('timeline.nextChangeAria')}
                title={t('timeline.nextChangeAria')}
                onClick={() => proposalPreview.onStepChange?.(1)}
              >
                <ChevronRightIcon size={16} />
              </IconButton>
            </div>
          ) : null}
        </div>
        <div
          className="kator-timeline-toolbar__group"
          role="toolbar"
          aria-label={t('timeline.zoomToolbarAria')}
        >
          <Button
            size="sm"
            variant="ghost"
            className="kator-btn--icon"
            aria-label={t('timeline.zoomOutAria')}
            title={t('timeline.zoomOutTitle')}
            onClick={() => onZoomStep(-12)}
          >
            <ZoomOutIcon size={16} />
          </Button>
          {(() => {
            const sliderMin = Math.min(
              1,
              zoomPxPerSecond > LAYOUT_LIMITS.timelineZoom.min
                ? zoomPxPerSecond
                : LAYOUT_LIMITS.timelineZoom.min,
            );
            const sliderMax = LAYOUT_LIMITS.timelineZoom.max;
            const logSpan = Math.log(sliderMax / sliderMin);
            const clampedZoom = Math.min(sliderMax, Math.max(sliderMin, zoomPxPerSecond));
            const sliderValue =
              logSpan > 0 ? Math.round((Math.log(clampedZoom / sliderMin) / logSpan) * 1000) : 0;
            return (
              <input
                type="range"
                className="kator-timeline-zoom-slider"
                aria-label={t('timeline.zoomAria')}
                aria-valuetext={formatZoomLabel(zoomPxPerSecond)}
                min={0}
                max={1000}
                step={1}
                value={sliderValue}
                style={
                  {
                    '--kator-slider-pct': `${String(sliderValue / 10)}%`,
                  } as CSSProperties
                }
                onChange={(event) => {
                  const pos = Number(event.target.value);
                  const nextZoom = sliderMin * Math.pow(sliderMax / sliderMin, pos / 1000);
                  onZoomChange(nextZoom);
                }}
              />
            );
          })()}
          <Button
            size="sm"
            variant="ghost"
            className="kator-btn--icon"
            aria-label={t('timeline.zoomInAria')}
            title={t('timeline.zoomInTitle')}
            onClick={() => onZoomStep(12)}
          >
            <ZoomInIcon size={16} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="kator-btn--icon"
            aria-label={t('timeline.zoomFitAria')}
            title={t('timeline.zoomFitTitle')}
            onClick={handleFitToView}
          >
            <FitWidthIcon size={16} />
          </Button>
        </div>
      </div>

      {project?.inside ? (
        <div className="kator-timeline-group" role="group" aria-label={t('group.openAria')}>
          <Button
            size="sm"
            variant="ghost"
            title={`${t('group.back')} (Esc)`}
            onClick={onCloseGroup}
          >
            <ArrowLeftIcon size={16} />
            {t('group.back')}
          </Button>
          <StackIcon size={16} />
          <strong>{openGroupName}</strong>
        </div>
      ) : null}
      {notice || dropNotice ? (
        <div className="kator-timeline-notice" role="status">
          <AlertTriangleIcon size={16} />
          <span className="kator-timeline-notice__text">{notice || dropNotice}</span>
          {dropNotice || onDismissNotice ? (
            <Button
              size="sm"
              variant="ghost"
              className="kator-btn--icon kator-timeline-notice__close"
              aria-label={t('common.close')}
              title={t('common.close')}
              onClick={() => {
                if (dropNotice) setDropNotice(null);
                onDismissNotice?.();
              }}
            >
              <CloseIcon size={12} />
            </Button>
          ) : null}
        </div>
      ) : null}
      <div
        ref={bodyRef}
        className="kator-timeline-body"
        tabIndex={-1}
        onKeyDown={(event) => {
          // Ctrl/Cmd+A inside the timeline selects every clip; Delete then removes them together.
          if (
            (event.ctrlKey || event.metaKey) &&
            !event.altKey &&
            !event.shiftKey &&
            event.key.toLowerCase() === 'a' &&
            !shouldSuppressShortcut(event.target)
          ) {
            event.preventDefault();
            selectAllOf(onSelectClip, orderedClipIds);
          }
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            if (onClearSelection) onClearSelection();
            else onSelectClip(undefined, 'clear', orderedClipIds);
          }
        }}
      >
        {!project ? (
          <div style={{ padding: 'var(--kator-space-3)' }}>
            <EmptyState
              title={t('timeline.noTimeline')}
              description={t('timeline.noTimelineDesc')}
            />
          </div>
        ) : (
          <div
            ref={canvasRef}
            className="kator-timeline-canvas"
            onPointerDown={handleMarqueePointerDown}
            onPointerMove={handleMarqueePointerMove}
            onPointerUp={endMarquee}
            onPointerCancel={endMarquee}
            onClickCapture={(event) => {
              if (suppressClickRef.current) {
                suppressClickRef.current = false;
                event.stopPropagation();
              }
            }}
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                if (onClearSelection) onClearSelection();
                else onSelectClip(undefined, 'clear', orderedClipIds);
              }
            }}
          >
            <div className="kator-timeline-ruler">
              <div className="kator-timeline-track-corner" aria-hidden="true">
                <span className="kator-timeline-track-corner__label">
                  {t('timeline.tracksHeader')}
                </span>
              </div>
              <div
                className="kator-timeline-ruler__lane"
                data-scrubbing={isScrubbing ? 'true' : undefined}
                style={{ minWidth: `${laneMinWidth}px` }}
                onPointerDown={handleRulerPointerDown}
                onPointerMove={handleRulerPointerMove}
                onPointerUp={handleRulerPointerUp}
                onPointerCancel={handleRulerPointerUp}
                onPointerLeave={() => {
                  if (hoverGuideRef.current) {
                    hoverGuideRef.current.style.opacity = '0';
                  }
                }}
              >
                <TimelineRulerTicks
                  rulerSeconds={rulerSeconds}
                  zoomPxPerSecond={zoomPxPerSecond}
                  majorStep={majorStep}
                  tickStep={tickStep}
                  laneMinWidth={laneMinWidth}
                />
                <TimelineKeyframes
                  project={project}
                  selectedClipIds={selectedClipIdSet}
                  zoomPxPerSecond={zoomPxPerSecond}
                  leadPx={LANE_LEAD_PX}
                  onSeek={(time) => onSeekTime(time)}
                />
                {project.markers?.length ? (
                  <TimelineMarkers
                    markers={project.markers}
                    zoomPxPerSecond={zoomPxPerSecond}
                    leadPx={LANE_LEAD_PX}
                    formatTime={(marker) => formatTimecode(marker.at)}
                    openMarkerId={openMarkerId}
                    onOpenMarkerChange={(id) => onOpenMarkerChange?.(id)}
                    onSeek={(marker) => onSeekTime(marker.at)}
                    onSubmitEdit={onSubmitEdit}
                    disabled={editingDisabled}
                  />
                ) : null}
                <div
                  ref={hoverGuideRef}
                  className="kator-timeline-hover-guide"
                  aria-hidden="true"
                />
                <div
                  ref={(el) => {
                    playheadMarkerRefs.current[0] = el;
                  }}
                  className="kator-timeline-playhead-cap"
                  title="Drag to scrub playhead"
                  style={{ transform: `translate3d(${playheadPx}px, 0, 0)` }}
                />
                <div
                  ref={(el) => {
                    playheadMarkerRefs.current[1] = el;
                  }}
                  className="kator-timeline-playhead"
                  style={{ transform: `translate3d(${playheadPx}px, 0, 0)` }}
                  aria-hidden="true"
                />
              </div>
            </div>

            {agentRenderedClips.length > 0 ? (
              <div className="kator-timeline-rendered">
                <div className="kator-timeline-track-header">{t('timeline.renderedClips')}</div>
                <ol
                  className="kator-timeline-rendered__clips"
                  aria-label={t('timeline.renderedClipsOrder')}
                  aria-live="polite"
                  style={{ paddingInline: LANE_LEAD_PX }}
                >
                  {agentRenderedClips.map((clip) => (
                    <li key={clip.mediaId} style={{ width: clip.seconds * zoomPxPerSecond }}>
                      {onPlayRenderedClip ? (
                        <Button
                          className="kator-timeline-rendered__play"
                          variant="ghost"
                          aria-label={t('timeline.playRenderedClip', { name: clip.name })}
                          aria-pressed={clip.mediaId === playingRenderedClipId}
                          title={t('timeline.playRenderedClip', { name: clip.name })}
                          onClick={() => onPlayRenderedClip(clip.mediaId)}
                        >
                          <PlayIcon size={12} aria-hidden="true" />
                          <span>{clip.name}</span>
                        </Button>
                      ) : (
                        <span>{clip.name}</span>
                      )}
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}

            <TimelineTracks
              onNotice={setDropNotice}
              playheadFrameRef={playheadFrameRef}
              snapping={snapping}
              rippleTrim={rippleTrim}
              onEditIntent={onEditIntent}
              onOpenGroup={onOpenGroup}
              onFindBeats={onFindBeats}
              canPaste={canPaste}
              proposalDiff={proposalDiff}
              project={project}
              playheadRef={playheadRef}
              onZoomStep={onZoomStep}
              onFitToView={handleFitToView}
              onSubmitEdit={onSubmitEdit}
              editingDisabled={editingDisabled}
              tracks={rows}
              trackHeights={trackHeights}
              setTrackHeight={setTrackHeight}
              mediaDropTrackId={mediaDropTrackId}
              clipsByTrackId={clipsByTrackId}
              mediaById={mediaById}
              laneMinWidth={tracksMinWidth}
              rulerSeconds={tracksSeconds}
              zoomPxPerSecond={zoomPxPerSecond}
              selectedClipIdSet={selectedClipIdSet}
              orderedClipIds={orderedClipIds}
              onSelectClip={onSelectClip}
              onClearSelection={onClearSelection}
            />
            {marquee ? (
              <div
                className="kator-timeline-marquee"
                aria-hidden="true"
                style={{
                  left: marquee.left,
                  top: marquee.top,
                  width: marquee.width,
                  height: marquee.height,
                }}
              />
            ) : null}
            <div className="kator-timeline-track-filler" aria-hidden="true">
              <div className="kator-timeline-track-header" />
            </div>
            <div
              ref={(el) => {
                playheadMarkerRefs.current[2] = el;
              }}
              className="kator-timeline-playhead-line"
              style={{ transform: `translate3d(${playheadPx}px, 0, 0)` }}
              aria-hidden="true"
            />
          </div>
        )}
      </div>
    </section>
  );
});
