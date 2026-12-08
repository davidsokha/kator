import type { MouseEvent } from 'react';
import type { RationalTime } from '@kator/contracts';
import { rationalTimeToSeconds } from '@kator/core';
import { Button, EmptyState, PanelHeader, StatusBadge } from '../ui/primitives.js';
import {
  formatTimebaseLabel,
  formatTimecode,
  getProjectDuration,
  type SelectionMode,
  type WorkspaceProjectView,
} from './workspace-store.js';

export interface TimelinePanelProps {
  readonly project: WorkspaceProjectView | null;
  readonly height: number;
  readonly zoomPxPerSecond: number;
  readonly playhead: RationalTime;
  readonly selectedClipIds: readonly string[];
  readonly onZoomStep: (delta: number) => void;
  readonly onZoomReset: () => void;
  readonly onSelectClip: (
    id: string | undefined,
    mode: SelectionMode,
    orderedIds: readonly string[],
  ) => void;
}

function getSelectionMode(event: MouseEvent<HTMLButtonElement>): SelectionMode {
  if (event.shiftKey) return 'range';
  if (event.ctrlKey || event.metaKey) return 'toggle';
  return 'replace';
}

/** Frame-aware timeline shell delegating rational time math to @kator/core. */
export function TimelinePanel({
  project,
  height,
  zoomPxPerSecond,
  playhead,
  selectedClipIds,
  onZoomStep,
  onZoomReset,
  onSelectClip,
}: TimelinePanelProps) {
  const orderedClipIds = project?.clips.map((clip) => clip.id) ?? [];
  const durationSeconds = rationalTimeToSeconds(getProjectDuration(project));
  const playheadSeconds = rationalTimeToSeconds(playhead);
  const rulerSeconds = Math.max(10, Math.ceil(durationSeconds) + 2);
  const tickMarks = Array.from({ length: rulerSeconds + 1 }, (_, sec) => sec);
  const playheadPx = Math.max(0, playheadSeconds * zoomPxPerSecond);

  return (
    <section
      className="kator-timeline-region"
      style={{ height: `${height}px` }}
      aria-label="Timeline"
    >
      <PanelHeader
        title="Timeline"
        subtitle={
          project
            ? `${formatTimebaseLabel(project.fpsNumerator, project.fpsDenominator)} · ${formatTimecode(playhead)}`
            : formatTimecode(playhead)
        }
        actions={
          <>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Zoom out timeline"
              title="Zoom out timeline (-)"
              onClick={() => onZoomStep(-12)}
            >
              -
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Reset timeline zoom"
              title="Reset timeline zoom"
              onClick={onZoomReset}
            >
              {zoomPxPerSecond}px/s
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Zoom in timeline"
              title="Zoom in timeline (+)"
              onClick={() => onZoomStep(12)}
            >
              +
            </Button>
          </>
        }
      />

      <div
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
          <>
            <div className="kator-timeline-ruler">
              <div className="kator-timeline-track-corner">Tracks</div>
              <div
                className="kator-timeline-ruler__lane"
                style={{ minWidth: `${rulerSeconds * zoomPxPerSecond}px` }}
              >
                {tickMarks.map((sec) => (
                  <span
                    key={sec}
                    className="kator-timeline-tick kator-mono"
                    style={{ left: `${sec * zoomPxPerSecond}px` }}
                  >
                    {sec}s
                  </span>
                ))}
                <div
                  className="kator-timeline-playhead"
                  style={{ left: `${playheadPx}px` }}
                  aria-hidden="true"
                />
              </div>
            </div>

            {project.tracks.map((track) => {
              const trackClips = project.clips.filter((clip) => clip.trackId === track.id);
              return (
                <div key={track.id} className="kator-timeline-track-row">
                  <div className="kator-timeline-track-header">
                    <span>{track.label}</span>
                    {track.locked ? <StatusBadge tone="warning" label="Locked" /> : null}
                    {track.muted ? <StatusBadge tone="neutral" label="Muted" /> : null}
                  </div>
                  <div
                    className="kator-timeline-track-lane"
                    style={{ minWidth: `${rulerSeconds * zoomPxPerSecond}px` }}
                    onClick={(event) => {
                      if (event.target === event.currentTarget) {
                        onSelectClip(undefined, 'clear', orderedClipIds);
                      }
                    }}
                  >
                    <div
                      className="kator-timeline-playhead"
                      style={{ left: `${playheadPx}px` }}
                      aria-hidden="true"
                    />
                    {trackClips.map((clip) => {
                      const startSec = rationalTimeToSeconds(clip.startTime);
                      const durSec = rationalTimeToSeconds(clip.durationTime);
                      const leftPx = startSec * zoomPxPerSecond;
                      const widthPx = Math.max(24, durSec * zoomPxPerSecond);
                      const selected = selectedClipIds.includes(clip.id);
                      const clipClasses = [
                        'kator-timeline-clip',
                        track.kind !== 'video' ? `kator-timeline-clip--${track.kind}` : '',
                        clip.missing ? 'kator-timeline-clip--missing' : '',
                      ]
                        .filter(Boolean)
                        .join(' ');

                      return (
                        <button
                          key={clip.id}
                          type="button"
                          className={clipClasses}
                          style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                          aria-selected={selected}
                          aria-label={`${clip.label} on ${track.label}${clip.locked ? ', locked' : ''}${clip.missing ? ', missing media' : ''}`}
                          onClick={(event) =>
                            onSelectClip(clip.id, getSelectionMode(event), orderedClipIds)
                          }
                        >
                          <span className="kator-timeline-clip__label">{clip.label}</span>
                          {clip.locked ? <StatusBadge tone="warning" label="Locked" /> : null}
                          {clip.missing ? <StatusBadge tone="danger" label="Missing" /> : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>
    </section>
  );
}
