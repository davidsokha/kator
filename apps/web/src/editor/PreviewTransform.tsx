import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ClipFraming, ClipMask } from '@kator/contracts';
import { DEFAULT_FRAMING, FRAMING_ZOOM_MIN, MASK_MIN_SIDE } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { pictureRect, rectStyle, visibleRect } from './picture-layout.js';
import type { MediaItemView, StageSize, TimelineClipView } from './workspace-store.js';

export interface ClipEditHandlers {
  readonly onDraftFraming: (clipId: string, framing: ClipFraming) => void;
  readonly onCommitFraming: (clipId: string, framing: ClipFraming) => void;
  readonly onDraftMasks: (clipId: string, masks: readonly ClipMask[]) => void;
  readonly onCommitMasks: (clipId: string, masks: readonly ClipMask[]) => void;
  readonly onCancel: () => void;
}

type Corner = 'nw' | 'ne' | 'sw' | 'se';
const CORNERS: readonly Corner[] = ['nw', 'ne', 'sw', 'se'];
/** Pulls the picture onto the stage's centre lines when it is dragged close to them. */
const CENTRE_SNAP = 0.012;
const SLOP_PX = 3;
/** The same ceiling as the Zoom slider. */
export const PICTURE_ZOOM_MAX = 4;
const ZOOM_SNAP = 0.015;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round = (value: number) => Math.round(value * 10_000) / 10_000;

export function dragFraming(start: ClipFraming, dx: number, dy: number): ClipFraming {
  const settle = (value: number) =>
    Math.abs(value) < CENTRE_SNAP ? 0 : round(clamp(value, -4, 4));
  return { ...start, x: settle(start.x + dx), y: settle(start.y + dy) };
}

/**
 * Zoom after pulling a corner, with the picture's centre staying where it is, exactly as the Zoom
 * slider does. `corner` and `delta` are in stage pixels, measured from the picture's centre.
 */
export function scaleFraming(
  start: ClipFraming,
  corner: { readonly x: number; readonly y: number },
  delta: { readonly x: number; readonly y: number },
  stageWidth: number,
): ClipFraming {
  const length = Math.max(corner.x ** 2 + corner.y ** 2, (stageWidth * 0.1) ** 2);
  const ratio = 1 + (delta.x * corner.x + delta.y * corner.y) / length;
  const zoom = clamp(start.zoom * ratio, FRAMING_ZOOM_MIN, PICTURE_ZOOM_MAX);
  return { ...start, zoom: Math.abs(zoom - 1) < ZOOM_SNAP ? 1 : Math.round(zoom * 100) / 100 };
}

/** Moves a covered area, or pulls one corner, keeping it inside the picture. */
export function dragMask(start: ClipMask, corner: Corner | null, dx: number, dy: number): ClipMask {
  if (!corner) {
    return {
      ...start,
      x: round(clamp(start.x + dx, 0, 1 - start.width)),
      y: round(clamp(start.y + dy, 0, 1 - start.height)),
    };
  }
  let left = start.x;
  let top = start.y;
  let right = start.x + start.width;
  let bottom = start.y + start.height;
  if (corner.includes('w')) left = clamp(left + dx, 0, right - MASK_MIN_SIDE);
  else right = clamp(right + dx, left + MASK_MIN_SIDE, 1);
  if (corner.includes('n')) top = clamp(top + dy, 0, bottom - MASK_MIN_SIDE);
  else bottom = clamp(bottom + dy, top + MASK_MIN_SIDE, 1);
  return {
    ...start,
    x: round(left),
    y: round(top),
    width: round(right - left),
    height: round(bottom - top),
  };
}

/**
 * Handles over the preview for the selected clip: drag the picture to reframe it, pull a corner
 * to zoom, and drag or resize its covered areas. A label shows the size while it is in use. The Inspector offers the same controls as fields.
 */
export function PreviewTransform({
  clip,
  media,
  stage,
  handlers,
  onPickAt,
}: {
  readonly clip: TimelineClipView;
  readonly media: MediaItemView | undefined;
  readonly stage: StageSize;
  readonly handlers: ClipEditHandlers;
  /** A click without a drag selects what is under it, as on the rest of the preview. */
  readonly onPickAt?: ((clientX: number, clientY: number) => void) | undefined;
}) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** What is being dragged: the picture, or a covered area by its number. */
  const [active, setActive] = useState<'picture' | number | null>(null);
  const rect = pictureRect(clip, media, stage);
  if (!rect) return null;
  const framing = clip.framing ?? DEFAULT_FRAMING;
  const masks = clip.masks ?? [];
  // A filled picture reaches past the stage, so its handles sit on the part that can be seen.
  const shown = visibleRect(rect, stage);

  /** Runs one drag: `draft` on every move, `commit` on release, nothing for a plain click. */
  function startDrag<T>(
    event: ReactPointerEvent<HTMLElement>,
    subject: 'picture' | number,
    widthPx: number,
    heightPx: number,
    next: (dx: number, dy: number) => T,
    draft: (value: T) => void,
    commit: (value: T) => void,
  ) {
    if (event.button !== 0 || !(widthPx > 0) || !(heightPx > 0)) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    const { pointerId, clientX, clientY } = event;
    let last: T | null = null;
    target.setPointerCapture?.(pointerId);
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      const px = e.clientX - clientX;
      const py = e.clientY - clientY;
      if (last === null && Math.hypot(px, py) < SLOP_PX) return;
      if (last === null) setActive(subject);
      last = next(px / widthPx, py / heightPx);
      draft(last);
    };
    const finish = (keep: boolean) => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      setActive(null);
      if (last === null) return;
      if (keep) commit(last);
      else handlers.onCancel();
    };
    const up = () => {
      const clicked = last === null && subject === 'picture';
      finish(true);
      if (clicked) onPickAt?.(clientX, clientY);
    };
    const cancel = () => finish(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      finish(false);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
  }

  const stageBox = () => rootRef.current?.getBoundingClientRect();

  return (
    <div
      ref={rootRef}
      className="kator-transform"
      data-transform-clip={clip.id}
      title={t('transform.reframeTitle')}
      onPointerDown={(event) => {
        const box = stageBox();
        startDrag(
          event,
          'picture',
          box?.width ?? 0,
          box?.height ?? 0,
          (dx, dy) => dragFraming(framing, dx, dy),
          (value) => handlers.onDraftFraming(clip.id, value),
          (value) => handlers.onCommitFraming(clip.id, value),
        );
      }}
    >
      <div className="kator-transform__picture" style={rectStyle(rect, stage)}>
        {masks.map((mask, index) => {
          const start = (event: ReactPointerEvent<HTMLElement>, corner: Corner | null) => {
            const box = stageBox();
            startDrag(
              event,
              index,
              ((box?.width ?? 0) * rect.width) / stage.width,
              ((box?.height ?? 0) * rect.height) / stage.height,
              (dx, dy) =>
                masks.map((item, i) => (i === index ? dragMask(mask, corner, dx, dy) : item)),
              (value) => handlers.onDraftMasks(clip.id, value),
              (value) => handlers.onCommitMasks(clip.id, value),
            );
          };
          return (
            <div
              key={index}
              className="kator-transform__mask"
              title={t('transform.maskTitle')}
              style={{
                left: `${String(mask.x * 100)}%`,
                top: `${String(mask.y * 100)}%`,
                width: `${String(mask.width * 100)}%`,
                height: `${String(mask.height * 100)}%`,
              }}
              onPointerDown={(event) => start(event, null)}
            >
              {CORNERS.map((corner) => (
                <span
                  key={corner}
                  className={`kator-transform__corner kator-transform__corner--${corner}`}
                  data-corner={corner}
                  onPointerDown={(event) => start(event, corner)}
                />
              ))}
              <span className="kator-transform__size kator-num" data-active={active === index}>
                {`${String(Math.round(mask.width * 100))}% × ${String(Math.round(mask.height * 100))}%`}
              </span>
            </div>
          );
        })}
      </div>
      <div className="kator-transform__visible" style={rectStyle(rect, stage)}>
        {CORNERS.map((corner) => (
          <span
            key={corner}
            className={`kator-transform__corner kator-transform__corner--${corner}`}
            data-picture-corner={corner}
            title={t('transform.zoomTitle')}
            onPointerDown={(event) => {
              const box = stageBox();
              const from = {
                x: (corner.includes('e') ? rect.width : 0) - rect.width / 2,
                y: (corner.includes('s') ? rect.height : 0) - rect.height / 2,
              };
              startDrag(
                event,
                'picture',
                box?.width ?? 0,
                box?.height ?? 0,
                (dx, dy) =>
                  scaleFraming(
                    framing,
                    from,
                    { x: dx * stage.width, y: dy * stage.height },
                    stage.width,
                  ),
                (value) => handlers.onDraftFraming(clip.id, value),
                (value) => handlers.onCommitFraming(clip.id, value),
              );
            }}
          />
        ))}
        <span className="kator-transform__size kator-num" data-active={active === 'picture'}>
          {`${String(rect.width)} × ${String(rect.height)} · ${String(Math.round(framing.zoom * 100))}%`}
        </span>
      </div>
    </div>
  );
}
