import { useRef, type PointerEvent as ReactPointerEvent, type KeyboardEvent } from 'react';
import type { DialogueLine } from './data.js';
import { formatSeconds } from './data.js';
import {
  CaptionsIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  StepForwardIcon,
} from '../../ui/icons.js';
import { Chip, IconButton, Segmented } from '../../ui/primitives.js';

export interface OcrRegion {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type PreviewMode = 'original' | 'dubbed';

export interface PreviewStageProps {
  readonly playhead: number;
  readonly duration: number;
  readonly isPlaying: boolean;
  readonly previewMode: PreviewMode;
  readonly activeLine: DialogueLine | null;
  readonly selectedLineId: string | null;
  readonly showOcrRegion: boolean;
  readonly ocrRegion: OcrRegion;
  readonly sceneLabel: string;
  readonly onTogglePlay: () => void;
  readonly onSeek: (seconds: number) => void;
  readonly onStepFrame: () => void;
  readonly onModeChange: (mode: PreviewMode) => void;
  readonly onOcrRegionChange: (region: OcrRegion) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function MockFootage() {
  return (
    <svg
      className="kator-la-footage"
      viewBox="0 0 1600 900"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <rect className="kator-la-footage__sky" width="1600" height="900" />
      <circle className="kator-la-footage__moon" cx="1230" cy="220" r="74" />
      <path
        className="kator-la-footage__hill kator-la-footage__hill--far"
        d="M0 520 C 210 420 370 470 560 430 C 760 388 930 448 1120 432 C 1310 416 1460 460 1600 420 L1600 640 L0 640 Z"
      />
      <path
        className="kator-la-footage__hill"
        d="M0 610 C 180 560 350 590 520 560 C 720 525 880 575 1080 548 C 1280 520 1460 566 1600 540 L1600 720 L0 720 Z"
      />
      <rect className="kator-la-footage__water" x="0" y="640" width="1600" height="260" />
      <g className="kator-la-footage__reflection">
        <rect x="1170" y="670" width="120" height="8" rx="4" />
        <rect x="1194" y="700" width="72" height="7" rx="3.5" />
        <rect x="1150" y="735" width="160" height="6" rx="3" />
        <rect x="1210" y="768" width="42" height="5" rx="2.5" />
      </g>
      <g className="kator-la-footage__pier">
        <rect x="0" y="640" width="690" height="30" />
        <rect x="70" y="670" width="26" height="150" />
        <rect x="240" y="670" width="26" height="150" />
        <rect x="410" y="670" width="26" height="150" />
        <rect x="580" y="670" width="26" height="150" />
      </g>
      <g className="kator-la-footage__boat">
        <path d="M1010 640 L1310 640 L1260 676 L1060 676 Z" />
        <rect x="1140" y="548" width="8" height="96" />
        <path d="M1148 560 L1230 612 L1148 612 Z" />
        <rect x="1040" y="610" width="230" height="26" rx="6" />
      </g>
      <g className="kator-la-footage__lantern">
        <rect x="922" y="520" width="10" height="160" />
        <circle cx="927" cy="508" r="34" />
      </g>
      <g className="kator-la-footage__figure kator-la-footage__figure--one">
        <circle cx="640" cy="540" r="34" />
        <path d="M590 760 C 590 650 606 600 640 592 C 680 600 692 668 690 760 Z" />
      </g>
      <g className="kator-la-footage__figure kator-la-footage__figure--two">
        <circle cx="770" cy="560" r="30" />
        <path d="M728 770 C 730 676 742 626 770 618 C 802 626 816 682 814 770 Z" />
      </g>
      <rect className="kator-la-footage__grain" width="1600" height="900" />
    </svg>
  );
}

export function PreviewStage({
  playhead,
  duration,
  isPlaying,
  previewMode,
  activeLine,
  selectedLineId,
  showOcrRegion,
  ocrRegion,
  sceneLabel,
  onTogglePlay,
  onSeek,
  onStepFrame,
  onModeChange,
  onOcrRegionChange,
}: PreviewStageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    readonly mode: 'move' | 'resize';
    readonly startX: number;
    readonly startY: number;
    readonly region: OcrRegion;
    readonly rect: DOMRect;
  } | null>(null);

  function updateRegion(next: Partial<OcrRegion>) {
    const merged = { ...ocrRegion, ...next };
    const w = clamp(merged.w, 12, 100);
    const h = clamp(merged.h, 6, 60);
    onOcrRegionChange({
      x: clamp(merged.x, 0, 100 - w),
      y: clamp(merged.y, 0, 100 - h),
      w,
      h,
    });
  }

  function beginDrag(mode: 'move' | 'resize', event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0 || !stageRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = stageRef.current.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    dragRef.current = {
      mode,
      startX: event.clientX,
      startY: event.clientY,
      region: ocrRegion,
      rect,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function handleDragMove(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = ((event.clientX - drag.startX) / drag.rect.width) * 100;
    const dy = ((event.clientY - drag.startY) / drag.rect.height) * 100;
    if (drag.mode === 'move') {
      updateRegion({ x: drag.region.x + dx, y: drag.region.y + dy });
    } else {
      updateRegion({
        w: clamp(drag.region.w + dx, 12, 100 - drag.region.x),
        h: clamp(drag.region.h + dy, 6, 100 - drag.region.y),
      });
    }
  }

  function endDrag(event: ReactPointerEvent<HTMLElement>) {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleRegionKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? 2 : 0.5;
    if (event.shiftKey) {
      const dw = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
      const dh = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
      updateRegion({ w: ocrRegion.w + dw, h: ocrRegion.h + dh });
      return;
    }
    const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
    const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
    updateRegion({ x: ocrRegion.x + dx, y: ocrRegion.y + dy });
  }

  const showRegion = showOcrRegion && previewMode === 'original';

  return (
    <section className="kator-la-preview" aria-label="Preview">
      <div className="kator-la-preview__viewport">
        <div
          ref={stageRef}
          className="kator-la-preview__stage"
          data-preview-mode={previewMode}
          data-scene={sceneLabel}
        >
          <MockFootage />
          <Chip variant="caption" tone="overlay" className="kator-la-preview__chip">
            <span>Sample footage</span>
            <span className="kator-la-preview__chip-sep" aria-hidden="true">
              ·
            </span>
            <span>Episode 03</span>
          </Chip>
          {selectedLineId && activeLine && previewMode === 'dubbed' ? (
            <Chip
              variant="caption"
              tone="overlay"
              className="kator-la-preview__compare-hint"
              role="status"
            >
              Line preview
            </Chip>
          ) : null}
          {activeLine ? (
            previewMode === 'original' ? (
              <div className="kator-la-subtitle kator-la-subtitle--burned" lang="zh">
                {activeLine.original}
              </div>
            ) : activeLine.translated.trim() ? (
              <div className="kator-la-subtitle kator-la-subtitle--dubbed" lang="km">
                {activeLine.translated}
              </div>
            ) : (
              <div className="kator-la-subtitle kator-la-subtitle--missing">No Khmer text yet</div>
            )
          ) : null}
          {showRegion ? (
            <>
              <div
                className="kator-la-ocr-shade kator-la-ocr-shade--top"
                style={{ height: `${ocrRegion.y}%` }}
                aria-hidden="true"
              />
              <div
                className="kator-la-ocr-shade kator-la-ocr-shade--left"
                style={{
                  top: `${ocrRegion.y}%`,
                  width: `${ocrRegion.x}%`,
                  height: `${ocrRegion.h}%`,
                }}
                aria-hidden="true"
              />
              <div
                className="kator-la-ocr-shade kator-la-ocr-shade--right"
                style={{
                  top: `${ocrRegion.y}%`,
                  left: `${ocrRegion.x + ocrRegion.w}%`,
                  width: `${100 - ocrRegion.x - ocrRegion.w}%`,
                  height: `${ocrRegion.h}%`,
                }}
                aria-hidden="true"
              />
              <div
                className="kator-la-ocr-shade kator-la-ocr-shade--bottom"
                style={{ top: `${ocrRegion.y + ocrRegion.h}%` }}
                aria-hidden="true"
              />
              <div
                className="kator-la-ocr-region"
                role="group"
                tabIndex={0}
                aria-label="Subtitle recognition area. Drag to move, drag the corner to resize, or use arrow keys."
                style={{
                  left: `${ocrRegion.x}%`,
                  top: `${ocrRegion.y}%`,
                  width: `${ocrRegion.w}%`,
                  height: `${ocrRegion.h}%`,
                }}
                onPointerDown={(event) => beginDrag('move', event)}
                onPointerMove={handleDragMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onKeyDown={handleRegionKey}
              >
                <span className="kator-la-ocr-region__label">Subtitle area</span>
                <span
                  className="kator-la-ocr-region__handle"
                  aria-hidden="true"
                  onPointerDown={(event) => beginDrag('resize', event)}
                  onPointerMove={handleDragMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                />
              </div>
            </>
          ) : null}
        </div>
      </div>
      <div className="kator-la-preview__transport" role="group" aria-label="Playback controls">
        <span className="kator-la-preview__time kator-num" aria-live="off">
          {formatSeconds(playhead)}
          <span className="kator-la-preview__time-sep"> / </span>
          {formatSeconds(duration)}
        </span>
        <div className="kator-la-preview__buttons">
          <IconButton
            variant="ghost"
            size="sm"
            aria-label="Jump to start"
            title="Jump to start"
            onClick={() => onSeek(0)}
          >
            <SkipBackIcon size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="sm"
            aria-label={isPlaying ? 'Pause' : 'Play'}
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            onClick={onTogglePlay}
          >
            {isPlaying ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
          </IconButton>
          <IconButton
            variant="ghost"
            size="sm"
            aria-label="Next frame"
            title="Next frame"
            onClick={onStepFrame}
          >
            <StepForwardIcon size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="sm"
            aria-label="Jump to end"
            title="Jump to end"
            onClick={() => onSeek(duration)}
          >
            <SkipForwardIcon size={16} />
          </IconButton>
        </div>
        <div className="kator-la-preview__mode">
          <CaptionsIcon size={14} />
          <Segmented
            ariaLabel="Preview audio and subtitles"
            size="sm"
            fit="content"
            value={previewMode}
            options={[
              { value: 'original', label: 'Original' },
              { value: 'dubbed', label: 'Dubbed' },
            ]}
            onChange={onModeChange}
          />
        </div>
      </div>
    </section>
  );
}
