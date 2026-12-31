import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { ClipCrop, ClipFraming, ClipMask, ClipShape } from '@kator/contracts';
import {
  CROP_KEEP_MIN,
  NO_CROP,
  DEFAULT_FRAMING,
  FRAMING_ZOOM_MIN,
  MASK_MIN_SIDE,
  SHAPE_POSITION_RANGE,
  SHAPE_SIZE_MAX,
  shapeGeometry,
  shownPicture,
  type PixelRect,
} from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { MoveIcon, RotateIcon } from '../ui/icons.js';
import {
  isSheet,
  pictureRect,
  rectStyle,
  shapeRect,
  throughGroup,
  tidyAngle,
  turnVector,
} from './picture-layout.js';
import type { MediaItemView, StageSize, TimelineClipView } from './workspace-store.js';

export interface ClipEditHandlers {
  readonly onDraftFraming: (clipId: string, framing: ClipFraming) => void;
  readonly onCommitFraming: (clipId: string, framing: ClipFraming) => void;
  readonly onDraftMasks: (clipId: string, masks: readonly ClipMask[]) => void;
  readonly onCommitMasks: (clipId: string, masks: readonly ClipMask[]) => void;
  readonly onDraftShape: (clipId: string, shape: ClipShape) => void;
  readonly onCommitShape: (clipId: string, shape: ClipShape) => void;
  readonly onCancel: () => void;
}

type Corner = 'nw' | 'ne' | 'sw' | 'se';
const CORNERS: readonly Corner[] = ['nw', 'ne', 'sw', 'se'];
const SIDES = ['top', 'right', 'bottom', 'left'] as const;
type Side = (typeof SIDES)[number];
/** A turn close to a quarter settles on it; with Shift it goes in steps. */
const ANGLE_SNAP = 2;
const ANGLE_STEP = 15;
/** Pulls the picture onto the stage's centre lines when it is dragged close to them. */
const CENTRE_SNAP = 0.012;
export const SLOP_PX = 3;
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

/** Hides more or less at one side. `dx` and `dy` are fractions of the picture, along its sides. */
export function dragCrop(start: ClipFraming, side: Side, dx: number, dy: number): ClipFraming {
  const crop = start.crop ?? NO_CROP;
  const opposite = SIDES[(SIDES.indexOf(side) + 2) % 4]!;
  const inward = { top: dy, right: -dx, bottom: -dy, left: dx }[side];
  const part = clamp(crop[side] + inward, 0, 1 - CROP_KEEP_MIN - crop[opposite]);
  const next: ClipCrop = { ...crop, [side]: part < CENTRE_SNAP ? 0 : round(part) };
  return { ...start, crop: next };
}

/** Turns with the pointer. `from` is where it was pressed, measured from the picture's middle. */
export function dragAngle(
  start: ClipFraming,
  from: { readonly x: number; readonly y: number },
  delta: { readonly x: number; readonly y: number },
  inSteps: boolean,
): ClipFraming {
  const turned = Math.atan2(from.y + delta.y, from.x + delta.x) - Math.atan2(from.y, from.x);
  const angle = (start.angle ?? 0) + (turned * 180) / Math.PI;
  const quarter = Math.round(angle / 90) * 90;
  const settled = inSteps
    ? Math.round(angle / ANGLE_STEP) * ANGLE_STEP
    : Math.abs(angle - quarter) < ANGLE_SNAP
      ? quarter
      : angle;
  return { ...start, angle: tidyAngle(settled) };
}

const CURSORS = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize'] as const;
/** The resize cursor for a handle that points `degrees` clockwise from up, once turned. */
const cursorAt = (degrees: number) => CURSORS[((Math.round(degrees / 45) % 4) + 4) % 4]!;
/**
 * A curved double arrow, bent around a corner that points `degrees` clockwise from up. Browsers
 * have no such cursor; this one is drawn like the system's resize arrows, white with a black edge.
 */
const turnCursor = (degrees: number) => {
  const arc = 'M6.5 13Q12 7 17.5 13';
  const heads = 'M4.5 15.5V10.5L9.5 15.5ZM19.5 15.5V10.5L14.5 15.5Z';
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
    `<g transform="rotate(${String(Math.round(degrees))} 12 12)" fill="none">` +
    `<path d="${arc}" stroke="black" stroke-width="3.4"/>` +
    `<path d="${heads}" fill="black" stroke="black" stroke-width="1.6"/>` +
    `<path d="${arc}" stroke="white" stroke-width="1.8"/><path d="${heads}" fill="white"/></g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, grab`;
};
const CORNER_AT: Readonly<Record<Corner, number>> = { ne: 45, se: 135, sw: 225, nw: 315 };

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

/** Moves a clip's mask. `dx` and `dy` are fractions of the picture. It settles on the middle. */
export function dragShape(start: ClipShape, dx: number, dy: number): ClipShape {
  const [min, max] = SHAPE_POSITION_RANGE;
  const settle = (value: number) =>
    Math.abs(value - 0.5) < CENTRE_SNAP ? 0.5 : round(clamp(value, min, max));
  return { ...start, x: settle(start.x + dx), y: settle(start.y + dy) };
}

/**
 * Pulls a corner of a clip's mask; its middle stays. `delta` is in pixels of the picture, along the
 * mask's own sides. A circle, a square and a text keep their proportions.
 */
export function scaleShape(
  start: ClipShape,
  corner: Corner,
  delta: { readonly x: number; readonly y: number },
  picture: { readonly width: number; readonly height: number },
): ClipShape {
  const { width, height } = shapeGeometry(start, picture);
  const outX = delta.x * (corner.includes('e') ? 2 : -2);
  const outY = delta.y * (corner.includes('s') ? 2 : -2);
  const size = (pixels: number, whole: number) =>
    round(clamp(pixels / whole, MASK_MIN_SIDE, SHAPE_SIZE_MAX));
  if (start.height !== undefined) {
    return {
      ...start,
      width: size(width + outX, picture.width),
      height: size(height + outY, picture.height),
    };
  }
  const length = Math.max(width ** 2 + height ** 2, 1);
  const ratio = 1 + (outX * width + outY * height) / length;
  return { ...start, width: size(width * ratio, picture.width) };
}

/**
 * Handles over the preview for the selected clip: drag the picture to reframe it, pull a corner
 * to zoom, a side to crop, or the knob or just outside a corner to turn it, and drag or resize
 * its covered areas. Its mask
 * has a grip in the middle, so that the picture can still be dragged through it. A label
 * under the picture shows its size. The Inspector offers the same controls as fields.
 */
export function PreviewTransform({
  clip,
  media,
  stage,
  handlers,
  onPickAt,
  isOnOther,
  group,
}: {
  readonly clip: TimelineClipView;
  readonly media: MediaItemView | undefined;
  readonly stage: StageSize;
  readonly handlers: ClipEditHandlers;
  /** A click without a drag selects what is under it, as on the rest of the preview. */
  readonly onPickAt?: ((clientX: number, clientY: number) => void) | undefined;
  /** Whether a press is on another clip and not on this one; the stage then handles it. */
  readonly isOnOther?: ((clientX: number, clientY: number) => boolean) | undefined;
  /** The group the clip is in, when that is moved, enlarged or turned, as it is now. */
  readonly group?: TimelineClipView | undefined;
}) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** What is being dragged: the picture, its angle, its mask, or a covered area by its number. */
  const [active, setActive] = useState<'picture' | 'angle' | 'shape' | number | null>(null);
  /** Ends a drag whose handles go away, so what it drew does not stay behind. */
  const cancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelRef.current?.(), []);
  const ownRect = pictureRect(clip, media, stage);
  const ownMasked = shapeRect(clip, media, stage);
  if (!ownRect || !ownMasked) return null;
  const framing = clip.framing ?? DEFAULT_FRAMING;
  // All below is where it is seen, so handles keep their size and drags are divided by the group's.
  const { rect, masked, zoom, turned, ...seen } = throughGroup(group, stage, {
    rect: ownRect,
    masked: ownMasked,
    angle: framing.angle ?? 0,
  });
  const masks = clip.masks ?? [];
  const { crop, angle, bounds } = shownPicture({ ...framing, angle: seen.angle }, rect);
  const shownBox = crop ?? { x: 0, y: 0, width: rect.width, height: rect.height };
  const pictureStyle = {
    ...rectStyle(rect, stage),
    ...(angle ? { transform: `rotate(${String(angle)}deg)` } : {}),
  };

  /** Runs one drag: `draft` on every move, `commit` on release, nothing for a plain click. */
  function startDrag<T>(
    event: ReactPointerEvent<HTMLElement>,
    subject: 'picture' | 'angle' | 'shape' | number,
    widthPx: number,
    heightPx: number,
    next: (dx: number, dy: number, shift: boolean) => T,
    draft: (value: T) => void,
    commit: (value: T) => void,
    /** For handles that turn with the picture: movement is measured along its own sides. */
    sides = 0,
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
      const along = turnVector({ x: px, y: py }, -sides);
      last = next(along.x / widthPx, along.y / heightPx, e.shiftKey);
      draft(last);
    };
    const finish = (keep: boolean) => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      cancelRef.current = null;
      setActive(null);
      if (last === null) return;
      if (keep) commit(last);
      else handlers.onCancel();
    };
    const up = () => {
      // Nothing is drawn outside the corners, so a click there also selects what is under it.
      const clicked =
        last === null && (subject === 'picture' || target.dataset['pictureTurn'] !== undefined);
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
    cancelRef.current = () => finish(false);
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
  }

  // The label goes under the picture. Without room there, it shows only during a drag.
  const labelTop = (bounds.y + bounds.height) / stage.height;
  const labelLeft = clamp((bounds.x + bounds.width / 2) / stage.width, 0.1, 0.9);
  const labelFits = labelTop > 0 && labelTop < 0.92;
  // The knob stands off the top side, or inside it when that would be off the stage.
  const knob = turnVector(
    {
      x: shownBox.x + shownBox.width / 2 - rect.width / 2,
      y: shownBox.y - rect.height / 2 - stage.height * 0.07,
    },
    angle,
  );
  const knobX = rect.x + rect.width / 2 + knob.x;
  const knobY = rect.y + rect.height / 2 + knob.y;
  const knobOutside = knobX > 0 && knobX < stage.width && knobY > 0 && knobY < stage.height;

  const stageBox = () => rootRef.current?.getBoundingClientRect();

  /** Turns the picture around its middle, from the knob or from just outside a corner. */
  const startTurn = (event: ReactPointerEvent<HTMLElement>) => {
    const box = stageBox();
    if (!box) return;
    const middle = {
      x: box.left + ((rect.x + rect.width / 2) / stage.width) * box.width,
      y: box.top + ((rect.y + rect.height / 2) / stage.height) * box.height,
    };
    const from = { x: event.clientX - middle.x, y: event.clientY - middle.y };
    startDrag(
      event,
      'angle',
      1,
      1,
      (x, y, shift) => dragAngle(framing, from, { x, y }, shift),
      (value) => handlers.onDraftFraming(clip.id, value),
      (value) => handlers.onCommitFraming(clip.id, value),
    );
  };

  return (
    <div
      ref={rootRef}
      className="kator-transform"
      data-transform-clip={clip.id}
      title={t('transform.reframeTitle')}
      onPointerDown={(event) => {
        if (isOnOther?.(event.clientX, event.clientY)) return;
        const box = stageBox();
        startDrag(
          event,
          'picture',
          (box?.width ?? 0) * zoom,
          (box?.height ?? 0) * zoom,
          (dx, dy) => dragFraming(framing, dx, dy),
          (value) => handlers.onDraftFraming(clip.id, value),
          (value) => handlers.onCommitFraming(clip.id, value),
          turned,
        );
      }}
    >
      <div className="kator-transform__picture" style={pictureStyle}>
        <div className="kator-transform__outline" style={rectStyle(shownBox, rect)} />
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
              angle,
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
      {clip.shape ? (
        <ShapeHandles
          shape={clip.shape}
          picture={masked}
          isActive={active === 'shape'}
          onDrag={(event, along, next) => {
            const box = stageBox();
            startDrag(
              event,
              'shape',
              (box?.width ?? 0) / stage.width,
              (box?.height ?? 0) / stage.height,
              (dx, dy) => next({ x: dx, y: dy }),
              (value) => handlers.onDraftShape(clip.id, value),
              (value) => handlers.onCommitShape(clip.id, value),
              angle + along,
            );
          }}
          style={{
            ...pictureStyle,
            ...rectStyle(masked, stage),
            // It turns with the picture, around the picture's middle.
            transformOrigin: `${String(((rect.x + rect.width / 2 - masked.x) / masked.width) * 100)}% ${String(((rect.y + rect.height / 2 - masked.y) / masked.height) * 100)}%`,
          }}
        />
      ) : null}
      <div className="kator-transform__visible" style={pictureStyle}>
        <div className="kator-transform__handles" style={rectStyle(shownBox, rect)}>
          {/* First, so that every other handle lies above these. */}
          {CORNERS.map((corner) => (
            <span
              key={corner}
              className={`kator-transform__turn kator-transform__turn--${corner}`}
              data-picture-turn={corner}
              style={{ cursor: turnCursor(CORNER_AT[corner] + angle) }}
              title={t('transform.rotateTitle')}
              onPointerDown={startTurn}
            />
          ))}
          {CORNERS.map((corner) => (
            <span
              key={corner}
              className={`kator-transform__corner kator-transform__corner--${corner}`}
              data-picture-corner={corner}
              style={{ cursor: cursorAt(CORNER_AT[corner] + angle) }}
              title={t('transform.zoomTitle')}
              onPointerDown={(event) => {
                const box = stageBox();
                const from = {
                  x: shownBox.x + (corner.includes('e') ? shownBox.width : 0) - rect.width / 2,
                  y: shownBox.y + (corner.includes('s') ? shownBox.height : 0) - rect.height / 2,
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
                  angle,
                );
              }}
            />
          ))}
          {(isSheet(clip) ? [] : SIDES).map((side, index) => (
            <span
              key={side}
              className={`kator-transform__side kator-transform__side--${side}`}
              data-picture-side={side}
              title={t('transform.cropTitle')}
              style={{ cursor: cursorAt(index * 90 + angle) }}
              onPointerDown={(event) => {
                const box = stageBox();
                startDrag(
                  event,
                  'picture',
                  ((box?.width ?? 0) * rect.width) / stage.width,
                  ((box?.height ?? 0) * rect.height) / stage.height,
                  (dx, dy) => dragCrop(framing, side, dx, dy),
                  (value) => handlers.onDraftFraming(clip.id, value),
                  (value) => handlers.onCommitFraming(clip.id, value),
                  angle,
                );
              }}
            />
          ))}
          <span
            className="kator-transform__knob"
            data-inside={!knobOutside}
            title={t('transform.rotateTitle')}
            style={{ cursor: turnCursor(angle) }}
            onPointerDown={startTurn}
          >
            <RotateIcon size={10} />
          </span>
        </div>
      </div>
      <span
        className="kator-transform__label kator-num"
        data-shown={labelFits || active === 'picture' || active === 'angle'}
        style={{
          left: `${String(labelLeft * 100)}%`,
          top: `min(${String(labelTop * 100)}% + 10px, 100% - 30px)`,
        }}
      >
        {active === 'angle'
          ? `${String(framing.angle ?? 0)}°`
          : `${String(Math.round(shownBox.width))} × ${String(Math.round(shownBox.height))}`}
      </span>
    </div>
  );
}

/** The outline of a clip's mask, with a grip to move it and corners to resize it. */
function ShapeHandles({
  shape,
  picture,
  isActive,
  onDrag,
  style,
}: {
  readonly shape: ClipShape;
  readonly picture: PixelRect;
  readonly isActive: boolean;
  /** Starts a drag that is measured in stage pixels along sides turned `along` degrees. */
  readonly onDrag: (
    event: ReactPointerEvent<HTMLElement>,
    along: number,
    next: (delta: { readonly x: number; readonly y: number }) => ClipShape,
  ) => void;
  readonly style: CSSProperties;
}) {
  const { t } = useI18n();
  const { cx, cy, width, height, angle } = shapeGeometry(shape, picture);
  const box = { x: cx - width / 2, y: cy - height / 2, width, height };
  return (
    <div className="kator-transform__visible" style={style}>
      <div
        className="kator-transform__shape"
        data-shape-kind={shape.kind}
        style={{ ...rectStyle(box, picture), transform: `rotate(${String(angle)}deg)` }}
      >
        <span
          className="kator-transform__grip"
          title={t('transform.shapeTitle')}
          onPointerDown={(event) =>
            onDrag(event, 0, ({ x, y }) => dragShape(shape, x / picture.width, y / picture.height))
          }
        >
          <MoveIcon size={12} />
        </span>
        {CORNERS.map((corner) => (
          <span
            key={corner}
            className={`kator-transform__corner kator-transform__corner--${corner}`}
            data-shape-corner={corner}
            onPointerDown={(event) =>
              onDrag(event, angle, (delta) => scaleShape(shape, corner, delta, picture))
            }
          />
        ))}
        <span className="kator-transform__size kator-num" data-active={isActive}>
          {`${String(Math.round(shape.width * 100))}% × ${String(Math.round((height / picture.height) * 100))}%`}
        </span>
      </div>
    </div>
  );
}
