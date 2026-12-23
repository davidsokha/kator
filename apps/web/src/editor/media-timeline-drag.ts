import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  canInsertPart,
  pixelsToFrames,
  planInsertMedia,
  type EditPlan,
  type PlannedEdit,
} from './edit-planning.js';
import type { MediaItemView, WorkspaceProjectView } from './workspace-store.js';

const MEDIA_DRAG_THRESHOLD_PX = 4;
/** Matches the timeline's left inset before frame 0 in TimelinePanel. */
const TIMELINE_LANE_LEAD_PX = 12;

export interface MediaTimelineDragOptions {
  readonly project: WorkspaceProjectView | null;
  readonly zoomPxPerSecond: number;
  readonly enabled: boolean;
  readonly onSubmitEdit: ((plan: PlannedEdit) => Promise<unknown>) | undefined;
  readonly onNotice: (message: string | null) => void;
}

interface MediaDropTarget {
  readonly trackId: string;
  readonly frame: number;
  readonly laneRect: DOMRect;
}

function dropTargetAt(
  clientX: number,
  clientY: number,
  project: WorkspaceProjectView | null,
  zoomPxPerSecond: number,
): MediaDropTarget | null {
  if (!project || typeof document === 'undefined') return null;
  const element = document.elementFromPoint(clientX, clientY);
  const lane =
    element instanceof Element ? element.closest<HTMLElement>('[data-media-drop-track-id]') : null;
  const trackId = lane?.dataset.mediaDropTrackId;
  if (!lane || !trackId || !project.tracks.some((track) => track.id === trackId)) return null;
  const laneRect = lane.getBoundingClientRect();
  const offset = clientX - laneRect.left - TIMELINE_LANE_LEAD_PX;
  return {
    trackId,
    frame: Math.max(0, pixelsToFrames(offset, zoomPxPerSecond, project)),
    laneRect,
  };
}

function acceptsMediaDrop(
  trackId: string,
  mediaId: string,
  project: WorkspaceProjectView | null,
): boolean {
  const media = project?.media.find((item) => item.id === mediaId);
  const track = project?.tracks.find((item) => item.id === trackId);
  if (!media || media.status !== 'ready' || !track || track.locked) return false;
  if (track.kind === 'audio') return media.kind === 'audio' || canInsertPart(media, 'audio');
  return track.kind === 'video' && media.kind !== 'audio';
}

/** A video dropped on an audio track leaves only its sound there. */
function planDrop(
  project: WorkspaceProjectView,
  mediaId: string,
  target: MediaDropTarget,
): EditPlan {
  const onAudio = project.tracks.find((track) => track.id === target.trackId)?.kind === 'audio';
  return planInsertMedia(
    project,
    mediaId,
    target.trackId,
    target.frame,
    true,
    onAudio ? 'audio' : 'both',
  );
}

/**
 * Pointer-driven media bin to timeline dragging. HTML5 drag-and-drop is unavailable in the
 * Windows WebView because Tauri replaces WebView2's drop handler for native file drops, so this
 * path is shared by the browser and desktop builds and leaves native file drops intact.
 */
export function useMediaTimelineDrag({
  project,
  zoomPxPerSecond,
  enabled,
  onSubmitEdit,
  onNotice,
}: MediaTimelineDragOptions) {
  const [draggingMediaId, setDraggingMediaId] = useState<string | null>(null);
  const [dropTrackId, setDropTrackId] = useState<string | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const activeCleanupRef = useRef<(() => void) | null>(null);
  const latestRef = useRef({ project, zoomPxPerSecond, enabled, onSubmitEdit, onNotice });
  latestRef.current = { project, zoomPxPerSecond, enabled, onSubmitEdit, onNotice };

  useEffect(
    () => () => {
      activeCleanupRef.current?.();
      activeCleanupRef.current = null;
    },
    [],
  );

  const onMediaPointerDown = useCallback(
    (mediaId: string, event: ReactPointerEvent<HTMLButtonElement>) => {
      const initial = latestRef.current;
      if (!initial.enabled || !initial.project || event.button !== 0) return;
      const media = initial.project.media.find((item) => item.id === mediaId);
      if (!media || media.status !== 'ready') return;

      activeCleanupRef.current?.();
      const pointerId = event.pointerId;
      const originX = event.clientX;
      const originY = event.clientY;
      let moved = false;
      let lastHover: string | null = null;

      const hidePreview = () => {
        if (!previewRef.current) return;
        previewRef.current.dataset.active = 'false';
        previewRef.current.textContent = '';
      };

      const updatePreview = (target: MediaDropTarget | null) => {
        const latest = latestRef.current;
        const preview = previewRef.current;
        if (!preview) return;
        if (
          !target ||
          !latest.project ||
          !acceptsMediaDrop(target.trackId, mediaId, latest.project)
        ) {
          hidePreview();
          return;
        }
        const plan = planDrop(latest.project, mediaId, target);
        if (!plan.ok) {
          hidePreview();
          return;
        }
        const { fpsNumerator, fpsDenominator } = latest.project;
        const framesToPx = (frames: number) =>
          ((frames * fpsDenominator) / fpsNumerator) * latest.zoomPxPerSecond;
        const left = target.laneRect.left + TIMELINE_LANE_LEAD_PX + framesToPx(plan.preview.start);
        preview.style.left = `${left}px`;
        preview.style.top = `${target.laneRect.top + 3}px`;
        preview.style.width = `${Math.max(2, framesToPx(plan.preview.length))}px`;
        preview.style.height = `${Math.max(16, target.laneRect.height - 6)}px`;
        preview.dataset.active = 'true';
        const label = latest.project.media.find((item) => item.id === mediaId)?.name ?? '';
        if (preview.textContent !== label) preview.textContent = label;
      };

      function finish() {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('keydown', onKeyDown, true);
        if (activeCleanupRef.current === finish) activeCleanupRef.current = null;
        setDraggingMediaId(null);
        setDropTrackId(null);
        if (ghostRef.current) ghostRef.current.style.transform = '';
        hidePreview();
      }

      function onPointerMove(move: globalThis.PointerEvent) {
        if (move.pointerId !== pointerId) return;
        if (!moved) {
          if (
            Math.hypot(move.clientX - originX, move.clientY - originY) < MEDIA_DRAG_THRESHOLD_PX
          ) {
            return;
          }
          moved = true;
          setDraggingMediaId(mediaId);
        }
        move.preventDefault();
        if (ghostRef.current) {
          ghostRef.current.style.transform = `translate3d(${move.clientX + 12}px, ${move.clientY + 12}px, 0)`;
        }
        const latest = latestRef.current;
        const target = dropTargetAt(
          move.clientX,
          move.clientY,
          latest.project,
          latest.zoomPxPerSecond,
        );
        const accepted =
          target && acceptsMediaDrop(target.trackId, mediaId, latest.project) ? target : null;
        const next = accepted?.trackId ?? null;
        if (next !== lastHover) {
          lastHover = next;
          setDropTrackId(next);
        }
        updatePreview(accepted);
      }

      function onPointerUp(up: globalThis.PointerEvent) {
        if (up.pointerId !== pointerId) return;
        const wasMoved = moved;
        finish();
        if (!wasMoved) return;
        const latest = latestRef.current;
        if (!latest.enabled || !latest.project || !latest.onSubmitEdit) return;
        const target = dropTargetAt(up.clientX, up.clientY, latest.project, latest.zoomPxPerSecond);
        if (!target) return;
        const plan = planDrop(latest.project, mediaId, target);
        if (plan.ok) void latest.onSubmitEdit(plan);
        else if (plan.reason !== 'No change.') latest.onNotice(plan.reason);
      }

      function onPointerCancel(cancel: globalThis.PointerEvent) {
        if (cancel.pointerId === pointerId) finish();
      }

      function onKeyDown(key: globalThis.KeyboardEvent) {
        if (key.key !== 'Escape' || !moved) return;
        key.preventDefault();
        key.stopImmediatePropagation();
        finish();
      }

      activeCleanupRef.current = finish;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('keydown', onKeyDown, true);
    },
    [],
  );

  const draggingMedia =
    draggingMediaId && project
      ? (project.media.find((item) => item.id === draggingMediaId) ?? null)
      : null;

  return { draggingMedia, dropTrackId, ghostRef, previewRef, onMediaPointerDown } as const;
}
