import type { RationalTime } from '@kator/contracts';
import { Button, StatusBadge } from '../ui/primitives.js';
import {
  formatTimebaseLabel,
  formatTimecode,
  type PreviewZoomMode,
  type WorkspaceProjectView,
} from './workspace-store.js';

export interface PreviewMonitorProps {
  readonly project: WorkspaceProjectView | null;
  readonly playhead: RationalTime;
  readonly isPlaying: boolean;
  readonly zoom: PreviewZoomMode;
  readonly onTogglePlay: () => void;
  readonly onStepFrames: (frames: number) => void;
  readonly onJumpStart: () => void;
  readonly onJumpEnd: () => void;
  readonly onZoomChange: (zoom: PreviewZoomMode) => void;
}

const ZOOM_CLASS_MAP: Record<PreviewZoomMode, string> = {
  fit: '',
  '50%': 'kator-preview-stage--50',
  '100%': 'kator-preview-stage--100',
  '200%': 'kator-preview-stage--200',
};

/** Neutral-surround preview stage with transport controls and rational timecode. */
export function PreviewMonitor({
  project,
  playhead,
  isPlaying,
  zoom,
  onTogglePlay,
  onStepFrames,
  onJumpStart,
  onJumpEnd,
  onZoomChange,
}: PreviewMonitorProps) {
  const timecode = formatTimecode(playhead);
  const fpsLabel = project
    ? formatTimebaseLabel(project.fpsNumerator, project.fpsDenominator)
    : 'No timebase';

  return (
    <section className="kator-preview-region" aria-label="Preview monitor">
      <div className="kator-preview-viewport" tabIndex={-1}>
        <div className={`kator-preview-stage ${ZOOM_CLASS_MAP[zoom]}`.trim()}>
          {project ? (
            <>
              <StatusBadge
                tone={isPlaying ? 'success' : 'neutral'}
                label={isPlaying ? 'Playing (preview mock)' : 'Paused'}
              />
              <strong>{project.projectName}</strong>
              <span className="kator-mono">
                {timecode} · {fpsLabel}
              </span>
            </>
          ) : (
            <>
              <StatusBadge tone="neutral" label="Inactive" />
              <span className="kator-muted">Preview inactive — no project loaded.</span>
            </>
          )}
        </div>
      </div>

      <div className="kator-preview-transport" role="toolbar" aria-label="Preview transport">
        <div className="kator-preview-transport__group">
          <span className="kator-mono" aria-label="Playhead timecode">
            {timecode}
          </span>
          <span className="kator-muted">{fpsLabel}</span>
        </div>

        <div className="kator-preview-transport__group">
          <Button
            size="sm"
            variant="ghost"
            aria-label="Jump to start"
            title="Jump to start (Home)"
            onClick={onJumpStart}
          >
            |&lt;
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Step backward one frame"
            title="Step backward 1 frame (ArrowLeft)"
            onClick={() => onStepFrames(-1)}
          >
            -1f
          </Button>
          <Button
            size="sm"
            variant={isPlaying ? 'primary' : 'secondary'}
            aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
            title="Play/Pause (Space)"
            onClick={onTogglePlay}
          >
            {isPlaying ? 'Pause' : 'Play'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Step forward one frame"
            title="Step forward 1 frame (ArrowRight)"
            onClick={() => onStepFrames(1)}
          >
            +1f
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Jump to end"
            title="Jump to end (End)"
            onClick={onJumpEnd}
          >
            &gt;|
          </Button>
        </div>

        <div className="kator-preview-transport__group">
          <label className="kator-muted" htmlFor="kator-preview-zoom">
            Zoom
          </label>
          <select
            id="kator-preview-zoom"
            aria-label="Preview zoom"
            className="kator-select"
            value={zoom}
            onChange={(event) => onZoomChange(event.target.value as PreviewZoomMode)}
          >
            <option value="fit">Fit</option>
            <option value="50%">50%</option>
            <option value="100%">100%</option>
            <option value="200%">200%</option>
          </select>
        </div>
      </div>
    </section>
  );
}
