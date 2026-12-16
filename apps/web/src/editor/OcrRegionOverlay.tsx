import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { DEFAULT_OCR_REGION, type OcrRegion } from '@kator/contracts';
import { useI18n } from '../i18n/index.js';

export const OCR_REGION_MIN_WIDTH = 12;
export const OCR_REGION_MIN_HEIGHT = 6;
export const OCR_REGION_MAX_HEIGHT = 60;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function rounded(value: number): number {
  return Math.round(value * 100) / 100;
}

export function clampOcrRegion(region: OcrRegion): OcrRegion {
  const w = rounded(clamp(region.w, OCR_REGION_MIN_WIDTH, 100));
  const h = rounded(clamp(region.h, OCR_REGION_MIN_HEIGHT, OCR_REGION_MAX_HEIGHT));
  return {
    x: rounded(clamp(region.x, 0, 100 - w)),
    y: rounded(clamp(region.y, 0, 100 - h)),
    w,
    h,
  };
}

export function nudgeOcrRegion(
  region: OcrRegion,
  key: string,
  resize: boolean,
  step = 0.5,
): OcrRegion {
  const dx = key === 'ArrowRight' ? step : key === 'ArrowLeft' ? -step : 0;
  const dy = key === 'ArrowDown' ? step : key === 'ArrowUp' ? -step : 0;
  if (resize) {
    return clampOcrRegion({ ...region, w: region.w + dx, h: region.h + dy });
  }
  return clampOcrRegion({ ...region, x: region.x + dx, y: region.y + dy });
}

/**
 * Draggable and keyboard-resizable subtitle OCR rectangle drawn over the preview picture.
 * Pointer drags adjust a transient region; keyboard arrows move it and Shift+arrows resize it.
 */
export function OcrRegionOverlay({
  region,
  onChange,
  disabled = false,
}: {
  readonly region: OcrRegion;
  readonly onChange: (region: OcrRegion) => void;
  readonly disabled?: boolean;
}) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    readonly mode: 'move' | 'resize';
    readonly startX: number;
    readonly startY: number;
    readonly region: OcrRegion;
    readonly rect: DOMRect;
  } | null>(null);
  const current = clampOcrRegion(region);

  function beginDrag(mode: 'move' | 'resize', event: PointerEvent<HTMLElement>): void {
    if (disabled || event.button !== 0 || !containerRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    dragRef.current = { mode, startX: event.clientX, startY: event.clientY, region: current, rect };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function handleMove(event: PointerEvent<HTMLElement>): void {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = ((event.clientX - drag.startX) / drag.rect.width) * 100;
    const dy = ((event.clientY - drag.startY) / drag.rect.height) * 100;
    if (drag.mode === 'move') {
      onChange(clampOcrRegion({ ...drag.region, x: drag.region.x + dx, y: drag.region.y + dy }));
    } else {
      onChange(clampOcrRegion({ ...drag.region, w: drag.region.w + dx, h: drag.region.h + dy }));
    }
  }

  function endDrag(event: PointerEvent<HTMLElement>): void {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (disabled || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    onChange(nudgeOcrRegion(current, event.key, event.shiftKey, event.shiftKey ? 2 : 0.5));
  }

  const regionStyle = {
    left: `${String(current.x)}%`,
    top: `${String(current.y)}%`,
    width: `${String(current.w)}%`,
    height: `${String(current.h)}%`,
  } as CSSProperties;
  const areaLabel = t('preview.ocrRegionLabel');

  return (
    <div ref={containerRef} className="kator-preview-ocr-overlay">
      <div
        className="kator-preview-ocr-shade"
        style={{ top: 0, left: 0, width: '100%', height: `${String(current.y)}%` }}
        aria-hidden="true"
      />
      <div
        className="kator-preview-ocr-shade"
        style={{
          top: `${String(current.y)}%`,
          left: 0,
          width: `${String(current.x)}%`,
          height: `${String(current.h)}%`,
        }}
        aria-hidden="true"
      />
      <div
        className="kator-preview-ocr-shade"
        style={{
          top: `${String(current.y)}%`,
          left: `${String(current.x + current.w)}%`,
          width: `${String(100 - current.x - current.w)}%`,
          height: `${String(current.h)}%`,
        }}
        aria-hidden="true"
      />
      <div
        className="kator-preview-ocr-shade"
        style={{
          top: `${String(current.y + current.h)}%`,
          left: 0,
          width: '100%',
          bottom: 0,
        }}
        aria-hidden="true"
      />
      <div
        className="kator-preview-ocr-region"
        role="group"
        tabIndex={disabled ? -1 : 0}
        aria-label={t('preview.ocrRegionAria')}
        aria-disabled={disabled || undefined}
        title={t('preview.ocrRegionTitle')}
        style={regionStyle}
        onPointerDown={(event) => beginDrag('move', event)}
        onPointerMove={handleMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={handleKeyDown}
      >
        <span className="kator-preview-ocr-region__label">{areaLabel}</span>
        <span
          className="kator-preview-ocr-region__handle"
          aria-hidden="true"
          onPointerDown={(event) => beginDrag('resize', event)}
          onPointerMove={handleMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        />
      </div>
    </div>
  );
}

export { DEFAULT_OCR_REGION };
