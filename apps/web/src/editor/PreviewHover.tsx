import { useEffect, useRef, useState, type RefObject } from 'react';
import type { RationalTime } from '@kator/contracts';
import { rectStyle } from './picture-layout.js';
import { clipAtPreviewPoint, clipOutline } from './preview-hit-test.js';
import { clipCoversTime, stageOf, type WorkspaceProjectView } from './workspace-store.js';

/** Outlines the clip under the pointer: the one a click would select. */
export function PreviewHover({
  stageRef,
  project,
  playhead,
  boxedClipId,
  openGroupId,
}: {
  readonly stageRef: RefObject<HTMLElement | null>;
  readonly project: WorkspaceProjectView;
  readonly playhead: RationalTime;
  /** The clip that already has its box and handles. */
  readonly boxedClipId: string | undefined;
  readonly openGroupId: string | null;
}) {
  /** Changes only when the pointer reaches another clip, so most moves redraw nothing. */
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const stage = stageOf(project);
  const shown = useRef({ project, playhead, openGroupId });
  shown.current = { project, playhead, openGroupId };

  useEffect(() => {
    const element = stageRef.current;
    if (!element) return undefined;
    const move = (event: PointerEvent) => {
      // A finger does not hover, and a drag is about the clip that is selected.
      if (event.pointerType === 'touch' || event.buttons !== 0) {
        setHoveredId(null);
        return;
      }
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const now = shown.current;
      const { width, height } = stageOf(now.project);
      const point = {
        x: ((event.clientX - box.left) / box.width) * width,
        y: ((event.clientY - box.top) / box.height) * height,
      };
      const hit = clipAtPreviewPoint(now.project, now.playhead, point, now.openGroupId);
      setHoveredId(hit?.id ?? null);
    };
    const leave = () => setHoveredId(null);
    element.addEventListener('pointermove', move, { passive: true });
    element.addEventListener('pointerleave', leave);
    return () => {
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerleave', leave);
    };
  }, [stageRef]);

  if (!hoveredId || hoveredId === boxedClipId) return null;
  const clip = project.clips.find((item) => item.id === hoveredId);
  // The playhead can leave the clip while the pointer stays.
  if (!clip || !clipCoversTime(clip, playhead)) return null;
  const outline = clipOutline(project, clip, playhead);
  if (!outline) return null;
  return (
    <div
      className="kator-preview-hover"
      aria-hidden="true"
      style={{
        ...rectStyle(outline.around, stage),
        ...(outline.angle ? { transform: `rotate(${String(outline.angle)}deg)` } : {}),
      }}
    >
      <div
        className="kator-preview-hover__box"
        data-hover-clip={clip.id}
        style={rectStyle(outline.box, outline.around)}
      />
    </div>
  );
}
