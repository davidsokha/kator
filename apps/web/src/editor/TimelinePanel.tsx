import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import type { RationalTime } from '@kator/contracts';
import { rationalTimeToSeconds, secondsToRationalTime } from '@kator/core';
import {
  AlertTriangleIcon,
  LockIcon,
  ScissorsIcon,
  VolumeXIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from '../ui/icons.js';
import { Button, EmptyState, StatusBadge } from '../ui/primitives.js';
import {
  formatTimebaseLabel,
  formatTimecode,
  getProjectDuration,
  LAYOUT_LIMITS,
  type MediaItemView,
  type SelectionMode,
  type TimelineClipView,
  type TimelineTrackView,
  type WorkspaceProjectView,
} from './workspace-store.js';
import {
  isPropertyLocked,
  pixelsToFrames,
  planMove,
  planTrimEdge,
  type EditPlan,
  type PlannedEdit,
} from './edit-planning.js';

export interface TimelinePanelProps {
  readonly project: WorkspaceProjectView | null;
  readonly height?: number | undefined;
  readonly zoomPxPerSecond: number;
  readonly playhead: RationalTime;
  readonly selectedClipIds: readonly string[];
  readonly onZoomStep: (delta: number) => void;
  readonly onZoomChange: (pxPerSecond: number) => void;
  readonly onZoomReset: () => void;
  readonly onSeekTime: (time: RationalTime) => void;
  readonly onSelectClip: (
    id: string | undefined,
    mode: SelectionMode,
    orderedIds: readonly string[],
  ) => void;
  /**
   * Submits a planned manual edit to the server. Resolves when the server has answered and the
   * project has been refreshed, so the drag preview can stay in place until then.
   */
  readonly onSubmitEdit?: ((plan: PlannedEdit) => Promise<unknown>) | undefined;
  /** True while edits cannot be sent (no connection, another edit pending, recovery needed). */
  readonly editingDisabled?: boolean | undefined;
  /** Requests a toolbar edit (split at the playhead). */
  readonly onEditIntent?: ((intent: { readonly kind: 'split' }) => void) | undefined;
  /** Why the last edit was refused, if it was. */
  readonly notice?: string | null | undefined;
}

type DragMode = 'start' | 'end' | 'move';

interface ClipDragState {
  readonly clipId: string;
  readonly mode: DragMode;
  readonly originX: number;
  readonly pointerId: number;
  moved: boolean;
  plan: EditPlan | null;
}

/** Below this width a clip shows no label or badges, only its outline and thumbnail. */
const COMPACT_CLIP_PX = 24;

/** Pointer travel before a press on a clip becomes a drag rather than a click. */
const DRAG_THRESHOLD_PX = 4;

const TRACK_HEADER_WIDTH = 136;
const LANE_LEAD_PX = 12;

function getSelectionMode(event: MouseEvent<HTMLButtonElement>): SelectionMode {
  if (event.shiftKey) return 'range';
  if (event.ctrlKey || event.metaKey) return 'toggle';
  return 'replace';
}

function formatRulerTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function splitTrackLabel(
  label: string,
  fallbackId: string,
  kind: 'video' | 'audio' | 'overlay',
): { code: string; name: string } {
  const parts = label.trim().split(/\s+/);
  if (parts.length >= 2 && parts[0]) {
    return { code: parts[0].toUpperCase(), name: parts.slice(1).join(' ') };
  }
  if (parts.length === 1 && parts[0] && parts[0].toLowerCase() === fallbackId.toLowerCase()) {
    const defaultName = kind === 'video' ? 'Video' : kind === 'audio' ? 'Audio' : 'Overlay';
    return { code: fallbackId.toUpperCase(), name: defaultName };
  }
  return { code: fallbackId.toUpperCase(), name: label };
}

function buildWaveformBars(clipId: string, count = 24): number[] {
  let seed = 2166136261;
  for (let i = 0; i < clipId.length; i += 1) {
    seed ^= clipId.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  const bars: number[] = [];
  for (let i = 0; i < count; i += 1) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const normalized = (seed >>> 0) / 4294967295;
    const envelope = Math.sin(((i + 0.5) / count) * Math.PI);
    const height = Math.round(20 + normalized * 52 + envelope * 20);
    bars.push(Math.min(92, Math.max(18, height)));
  }
  return bars;
}

const TimelineRulerTicks = memo(function TimelineRulerTicks({
  rulerSeconds,
  zoomPxPerSecond,
  majorStep,
  tickStep,
}: {
  readonly rulerSeconds: number;
  readonly zoomPxPerSecond: number;
  readonly majorStep: number;
  readonly tickStep: number;
}) {
  const tickMarks = useMemo(() => {
    const tickCount = Math.floor(rulerSeconds / tickStep) + 1;
    return Array.from({ length: tickCount }, (_, index) => Number((index * tickStep).toFixed(2)));
  }, [rulerSeconds, tickStep]);

  return (
    <>
      {tickMarks.map((sec) => {
        const isMajor = Number.isInteger(sec) && sec % majorStep === 0;
        return (
          <span
            key={sec}
            className={`kator-timeline-tick kator-mono ${isMajor ? 'kator-timeline-tick--major' : 'kator-timeline-tick--minor'}`}
            style={{ left: `${sec * zoomPxPerSecond + LANE_LEAD_PX}px` }}
          >
            {isMajor ? (
              <span className="kator-timeline-tick__label">{formatRulerTime(sec)}</span>
            ) : null}
          </span>
        );
      })}
    </>
  );
});

const TimelineTracks = memo(function TimelineTracks({
  tracks,
  clipsByTrackId,
  mediaById,
  laneMinWidth,
  zoomPxPerSecond,
  selectedClipIdSet,
  orderedClipIds,
  onSelectClip,
  project,
  onSubmitEdit,
  editingDisabled,
}: {
  readonly project: WorkspaceProjectView;
  readonly onSubmitEdit: TimelinePanelProps['onSubmitEdit'];
  readonly editingDisabled: boolean;
  readonly tracks: readonly TimelineTrackView[];
  readonly clipsByTrackId: ReadonlyMap<string, readonly TimelineClipView[]>;
  readonly mediaById: ReadonlyMap<string, MediaItemView>;
  readonly laneMinWidth: number;
  readonly zoomPxPerSecond: number;
  readonly selectedClipIdSet: ReadonlySet<string>;
  readonly orderedClipIds: readonly string[];
  readonly onSelectClip: TimelinePanelProps['onSelectClip'];
}) {
  const laneStyle = useMemo(() => ({ minWidth: `${laneMinWidth}px` }), [laneMinWidth]);
  const dragRef = useRef<ClipDragState | null>(null);
  const suppressClickRef = useRef(false);
  // Where the dragged clip is drawn: during the drag, and until the server has answered.
  const [preview, setPreview] = useState<{
    clipId: string;
    start: number;
    length: number;
  } | null>(null);
  const canEdit = Boolean(onSubmitEdit) && !editingDisabled;

  const planFor = useCallback(
    (drag: ClipDragState, clientX: number): EditPlan => {
      const frames = pixelsToFrames(clientX - drag.originX, zoomPxPerSecond, project);
      return drag.mode === 'move'
        ? planMove(project, drag.clipId, frames)
        : planTrimEdge(project, drag.clipId, drag.mode, frames);
    },
    [project, zoomPxPerSecond],
  );

  function handleClipPointerDown(event: PointerEvent<HTMLButtonElement>, clip: TimelineClipView) {
    if (!canEdit || event.button !== 0 || preview) return;
    const handle = (event.target as HTMLElement).closest('[data-trim-edge]');
    const edge = handle?.getAttribute('data-trim-edge');
    const mode: DragMode = edge === 'start' || edge === 'end' ? edge : 'move';
    if (mode === 'move' ? isPropertyLocked(clip, 'move') : isPropertyLocked(clip, 'trim')) return;
    dragRef.current = {
      clipId: clip.id,
      mode,
      originX: event.clientX,
      pointerId: event.pointerId,
      moved: false,
      plan: null,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function handleClipPointerMove(event: PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.abs(event.clientX - drag.originX) < DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    drag.plan = planFor(drag, event.clientX);
    if (drag.plan.ok) {
      setPreview({ clipId: drag.clipId, ...drag.plan.preview });
    } else {
      setPreview(null);
    }
  }

  function endDrag(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag.moved) return;
    suppressClickRef.current = true;
    const plan = commit ? planFor(drag, event.clientX) : null;
    if (!plan?.ok || !onSubmitEdit) {
      setPreview(null);
      return;
    }
    setPreview({ clipId: drag.clipId, ...plan.preview });
    void onSubmitEdit(plan).finally(() => setPreview(null));
  }

  const framesToPx = (frames: number) =>
    ((frames * project.fpsDenominator) / project.fpsNumerator) * zoomPxPerSecond;

  return (
    <>
      {tracks.map((track) => {
        const trackClips = clipsByTrackId.get(track.id) ?? [];
        const parsedLabel = splitTrackLabel(track.label, track.id, track.kind);
        return (
          <div
            key={track.id}
            className={`kator-timeline-track-row kator-timeline-track-row--${track.kind}`}
          >
            <div className="kator-timeline-track-header">
              <div className="kator-timeline-track-header__main">
                <span className={`kator-track-badge kator-track-badge--${track.kind}`}>
                  {parsedLabel.code}
                </span>
                <div className="kator-timeline-track-header__meta">
                  <span className="kator-track-name">{parsedLabel.name}</span>
                  <span className="kator-track-count kator-mono">
                    {trackClips.length} {trackClips.length === 1 ? 'clip' : 'clips'}
                  </span>
                </div>
              </div>
              <div className="kator-timeline-track-header__flags">
                {track.locked ? (
                  <span className="kator-track-flag kator-track-flag--warning" title="Locked">
                    <LockIcon size={12} />
                    <span className="kator-sr-only">Locked</span>
                  </span>
                ) : null}
                {track.muted ? (
                  <span className="kator-track-flag" title="Muted">
                    <VolumeXIcon size={12} />
                    <span className="kator-sr-only">Muted</span>
                  </span>
                ) : null}
              </div>
            </div>
            <div
              className="kator-timeline-track-lane"
              style={laneStyle}
              onClick={(event) => {
                if (event.target === event.currentTarget) {
                  onSelectClip(undefined, 'clear', orderedClipIds);
                }
              }}
            >
              {trackClips.map((clip) => {
                const clipPreview = preview?.clipId === clip.id ? preview : null;
                const startSec = rationalTimeToSeconds(clip.startTime);
                const durSec = clipPreview
                  ? (clipPreview.length * project.fpsDenominator) / project.fpsNumerator
                  : rationalTimeToSeconds(clip.durationTime);
                const leftPx = clipPreview
                  ? framesToPx(clipPreview.start) + LANE_LEAD_PX
                  : startSec * zoomPxPerSecond + LANE_LEAD_PX;
                // Draw each clip within its own time span. A minimum width made short clips (for
                // example a few frames left by a split) look as if they overlapped their
                // neighbours. A 2 px gap separates adjacent clips when there is room for it.
                const spanPx = durSec * zoomPxPerSecond;
                const widthPx = spanPx >= 6 ? spanPx - 2 : Math.max(1, spanPx - 0.5);
                const compact = widthPx < COMPACT_CLIP_PX;
                const canTrim = canEdit && !isPropertyLocked(clip, 'trim');
                const canMove = canEdit && !isPropertyLocked(clip, 'move');
                const selected = selectedClipIdSet.has(clip.id);
                const clipClasses = [
                  'kator-timeline-clip',
                  track.kind !== 'video' ? `kator-timeline-clip--${track.kind}` : '',
                  clip.missing ? 'kator-timeline-clip--missing' : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                const thumbUrl = !clip.missing
                  ? (clip.thumbnailUrl ?? mediaById.get(clip.mediaId)?.thumbnailUrl)
                  : undefined;
                const waveformBars =
                  track.kind === 'audio' && !clip.missing && !thumbUrl
                    ? buildWaveformBars(clip.id)
                    : null;

                return (
                  <button
                    key={clip.id}
                    type="button"
                    className={clipClasses}
                    style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                    aria-selected={selected}
                    aria-label={`${clip.label} on ${track.label}${clip.locked ? ', locked' : ''}${clip.missing ? ', missing media' : ''}`}
                    data-movable={canMove ? 'true' : undefined}
                    data-compact={compact ? 'true' : undefined}
                    title={compact ? clip.label : undefined}
                    data-dragging={clipPreview ? 'true' : undefined}
                    onPointerDown={(event) => handleClipPointerDown(event, clip)}
                    onPointerMove={handleClipPointerMove}
                    onPointerUp={(event) => endDrag(event, true)}
                    onPointerCancel={(event) => endDrag(event, false)}
                    onClick={(event) => {
                      if (suppressClickRef.current) {
                        suppressClickRef.current = false;
                        return;
                      }
                      onSelectClip(clip.id, getSelectionMode(event), orderedClipIds);
                    }}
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
                    <span
                      className="kator-timeline-clip__edge kator-timeline-clip__edge--left"
                      aria-hidden="true"
                    />
                    <span className="kator-timeline-clip__header">
                      <span className="kator-timeline-clip__label">{clip.label}</span>
                      <span className="kator-timeline-clip__flags">
                        {widthPx >= 96 ? (
                          <span className="kator-timeline-clip__duration kator-mono">
                            {durSec.toFixed(1)}s
                          </span>
                        ) : null}
                        {clip.locked ? (
                          <span
                            className="kator-track-flag kator-track-flag--warning"
                            title="Locked"
                          >
                            <LockIcon size={12} />
                            <span className="kator-sr-only">Locked</span>
                          </span>
                        ) : null}
                        {clip.missing ? (
                          <StatusBadge
                            tone="danger"
                            icon={<AlertTriangleIcon size={12} />}
                            label="Missing"
                          />
                        ) : null}
                      </span>
                    </span>
                    <span className="kator-timeline-clip__body" aria-hidden="true">
                      {thumbUrl ? (
                        <span
                          className="kator-timeline-clip__filmstrip"
                          style={{ backgroundImage: `url("${thumbUrl}")` }}
                        />
                      ) : waveformBars ? (
                        <svg
                          className="kator-timeline-clip__waveform"
                          viewBox="0 0 240 100"
                          preserveAspectRatio="none"
                        >
                          {waveformBars.map((barHeight, barIndex) => (
                            <rect
                              key={barIndex}
                              x={barIndex * 10 + 2}
                              y={100 - barHeight}
                              width={6}
                              height={barHeight}
                              rx={1}
                            />
                          ))}
                        </svg>
                      ) : null}
                    </span>
                    <span
                      className="kator-timeline-clip__edge kator-timeline-clip__edge--right"
                      aria-hidden="true"
                    />
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </>
  );
});

/** Full-width frame-aware timeline delegating rational time math to @kator/core. */
export const TimelinePanel = memo(function TimelinePanel({
  project,
  height,
  zoomPxPerSecond,
  playhead,
  selectedClipIds,
  onZoomStep,
  onZoomChange,
  onZoomReset,
  onSeekTime,
  onSelectClip,
  onSubmitEdit,
  editingDisabled = false,
  onEditIntent,
  notice = null,
}: TimelinePanelProps) {
  const orderedClipIds = useMemo(() => project?.clips.map((clip) => clip.id) ?? [], [project]);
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
  const durationSeconds = useMemo(
    () => rationalTimeToSeconds(getProjectDuration(project)),
    [project],
  );
  const playheadSeconds = rationalTimeToSeconds(playhead);
  const rulerSeconds = Math.max(18, Math.ceil(durationSeconds) + 4);
  const majorStep = zoomPxPerSecond >= 72 ? 1 : zoomPxPerSecond <= 24 ? 5 : 2;
  const tickStep = zoomPxPerSecond >= 72 ? 0.5 : 1;
  const laneMinWidth = rulerSeconds * zoomPxPerSecond + LANE_LEAD_PX * 2;
  const playheadPx = Math.max(0, playheadSeconds * zoomPxPerSecond) + LANE_LEAD_PX;
  const fpsNumerator = project?.fpsNumerator ?? 30000;
  const fpsDenominator = project?.fpsDenominator ?? 1001;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const hoverGuideRef = useRef<HTMLDivElement | null>(null);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const scrubRef = useRef<{
    active: boolean;
    rect: DOMRect | null;
    pendingX: number | null;
    rafId: number;
  }>({ active: false, rect: null, pendingX: null, rafId: 0 });

  function handleFitToView() {
    const bodyWidth = bodyRef.current?.clientWidth ?? 0;
    const availableWidth = bodyWidth - TRACK_HEADER_WIDTH - LANE_LEAD_PX - 24;
    if (durationSeconds > 0 && availableWidth > 0) {
      const targetZoom = Math.round(availableWidth / durationSeconds);
      const clamped = Math.min(
        LAYOUT_LIMITS.timelineZoom.max,
        Math.max(LAYOUT_LIMITS.timelineZoom.min, targetZoom),
      );
      onZoomChange(clamped);
      return;
    }
    onZoomReset();
  }

  function seekFromClientX(clientX: number, rect: DOMRect) {
    if (!project) return;
    const offsetPx = Math.max(0, clientX - rect.left - LANE_LEAD_PX);
    const rawSeconds = offsetPx / zoomPxPerSecond;
    const clampedSeconds = durationSeconds > 0 ? Math.min(rawSeconds, durationSeconds) : 0;
    onSeekTime(secondsToRationalTime(clampedSeconds, fpsNumerator, fpsDenominator, 'round'));
  }

  function handleRulerPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !project) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    scrubRef.current.active = true;
    scrubRef.current.rect = rect;
    scrubRef.current.pendingX = null;
    if (hoverGuideRef.current) {
      hoverGuideRef.current.style.opacity = '0';
    }
    setIsScrubbing(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    seekFromClientX(event.clientX, rect);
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
          seekFromClientX(x, rect);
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
    if (pendingX !== null && rect) {
      seekFromClientX(pendingX, rect);
    }
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  return (
    <section
      className="kator-timeline-region"
      style={height !== undefined ? { height: `${height}px` } : undefined}
      aria-label="Timeline"
    >
      <div className="kator-timeline-toolbar">
        <h2 className="kator-sr-only">Timeline</h2>
        <div className="kator-timeline-toolbar__group" role="toolbar" aria-label="Edit tools">
          {onEditIntent ? (
            <Button
              size="sm"
              variant="ghost"
              className="kator-btn--icon"
              aria-label="Split clip at playhead"
              title="Split clip at playhead (S)"
              disabled={!project || editingDisabled}
              onClick={() => onEditIntent({ kind: 'split' })}
            >
              <ScissorsIcon size={16} />
            </Button>
          ) : null}
          <span className="kator-mono kator-timeline-toolbar__summary">
            {project
              ? `${formatTimebaseLabel(project.fpsNumerator, project.fpsDenominator)} · ${formatRulerTime(Math.round(durationSeconds))} · ${project.clips.length} ${project.clips.length === 1 ? 'clip' : 'clips'}`
              : 'No project open'}
          </span>
        </div>
        <div className="kator-timeline-toolbar__group" role="toolbar" aria-label="Timeline zoom">
          <Button
            size="sm"
            variant="ghost"
            className="kator-btn--icon"
            aria-label="Zoom out timeline"
            title="Zoom out timeline (-)"
            onClick={() => onZoomStep(-12)}
          >
            <ZoomOutIcon size={16} />
          </Button>
          <input
            type="range"
            className="kator-timeline-zoom-slider"
            aria-label="Timeline zoom"
            min={LAYOUT_LIMITS.timelineZoom.min}
            max={LAYOUT_LIMITS.timelineZoom.max}
            step={4}
            value={zoomPxPerSecond}
            style={
              {
                '--kator-slider-pct': `${Math.min(100, Math.max(0, ((zoomPxPerSecond - LAYOUT_LIMITS.timelineZoom.min) / (LAYOUT_LIMITS.timelineZoom.max - LAYOUT_LIMITS.timelineZoom.min)) * 100))}%`,
              } as CSSProperties
            }
            onChange={(event) => onZoomChange(Number(event.target.value))}
          />
          <Button
            size="sm"
            variant="ghost"
            className="kator-btn--icon"
            aria-label="Zoom in timeline"
            title="Zoom in timeline (+)"
            onClick={() => onZoomStep(12)}
          >
            <ZoomInIcon size={16} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="kator-mono kator-timeline-toolbar__zoom"
            aria-label="Reset timeline zoom"
            title="Reset timeline zoom"
            onClick={onZoomReset}
          >
            {zoomPxPerSecond}px/s
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Fit timeline to view"
            title="Fit sequence to view"
            onClick={handleFitToView}
          >
            Fit
          </Button>
        </div>
      </div>

      {notice ? (
        <div className="kator-timeline-notice" role="status">
          <AlertTriangleIcon size={14} />
          <span>{notice}</span>
        </div>
      ) : null}
      <div
        ref={bodyRef}
        className="kator-timeline-body"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            onSelectClip(undefined, 'clear', orderedClipIds);
          }
        }}
      >
        {!project ? (
          <div style={{ padding: 'var(--kator-space-3)' }}>
            <EmptyState
              title="No timeline active"
              description="Open a project to inspect tracks, rational timecode, and clips."
            />
          </div>
        ) : (
          <div className="kator-timeline-canvas">
            <div className="kator-timeline-ruler">
              <div className="kator-timeline-track-corner kator-mono">
                {formatTimecode(playhead)}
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
                />
                <div
                  ref={hoverGuideRef}
                  className="kator-timeline-hover-guide"
                  aria-hidden="true"
                />
                <div
                  className="kator-timeline-playhead-cap"
                  title="Drag to scrub playhead"
                  style={{ transform: `translate3d(${playheadPx}px, 0, 0)` }}
                />
                <div
                  className="kator-timeline-playhead"
                  style={{ transform: `translate3d(${playheadPx}px, 0, 0)` }}
                  aria-hidden="true"
                />
              </div>
            </div>

            <TimelineTracks
              project={project}
              onSubmitEdit={onSubmitEdit}
              editingDisabled={editingDisabled}
              tracks={project.tracks}
              clipsByTrackId={clipsByTrackId}
              mediaById={mediaById}
              laneMinWidth={laneMinWidth}
              zoomPxPerSecond={zoomPxPerSecond}
              selectedClipIdSet={selectedClipIdSet}
              orderedClipIds={orderedClipIds}
              onSelectClip={onSelectClip}
            />
            <div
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
