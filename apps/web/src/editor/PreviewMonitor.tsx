import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { RationalTime } from '@kator/contracts';
import { rationalTimeToSeconds, secondsToRationalTime } from '@kator/core';
import {
  AlertTriangleIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  StepBackIcon,
  StepForwardIcon,
  VolumeIcon,
  VolumeXIcon,
} from '../ui/icons.js';
import { Button, Select, StatusBadge, type SelectOption } from '../ui/primitives.js';
import {
  formatTimebaseLabel,
  formatTimecode,
  type MediaItemView,
  type PreviewZoomMode,
  type TimelineClipView,
  type WorkspaceProjectView,
  clipCoversTime,
} from './workspace-store.js';

export interface PreviewMonitorProps {
  readonly project: WorkspaceProjectView | null;
  readonly playhead: RationalTime;
  readonly projectDuration: RationalTime;
  readonly isPlaying: boolean;
  readonly zoom: PreviewZoomMode;
  readonly seekVersion?: number | undefined;
  readonly onTogglePlay: () => void;
  readonly onStepFrames: (frames: number) => void;
  readonly onSeekTime: (time: RationalTime) => void;
  readonly onJumpStart: () => void;
  readonly onJumpEnd: () => void;
  readonly onZoomChange: (zoom: PreviewZoomMode) => void;
  readonly onPlaybackTick?: ((time: RationalTime) => void) | undefined;
  readonly onPlaybackStop?: (() => void) | undefined;
  readonly onVideoElementChange?: ((element: HTMLVideoElement | null) => void) | undefined;
  readonly onMutedChange?: ((muted: boolean) => void) | undefined;
}

const ZOOM_OPTIONS: readonly SelectOption<PreviewZoomMode>[] = [
  { value: 'fit', label: 'Fit' },
  { value: '50%', label: '50%' },
  { value: '100%', label: '100%' },
  { value: '200%', label: '200%' },
];

const ZOOM_CLASS_MAP: Record<PreviewZoomMode, string> = {
  fit: '',
  '50%': 'kator-preview-stage--50',
  '100%': 'kator-preview-stage--100',
  '200%': 'kator-preview-stage--200',
};

function findActiveVideoAtPlayhead(
  project: WorkspaceProjectView | null,
  playhead: RationalTime,
  playheadSeconds: number,
): {
  clip: TimelineClipView;
  media: MediaItemView | undefined;
  offsetSeconds: number;
  startSeconds: number;
  durationSeconds: number;
  /** Where the clip starts inside its media file; split and trimmed clips start part way in. */
  sourceInSeconds: number;
} | null {
  if (!project) return null;
  const mediaById = new Map(project.media.map((item) => [item.id, item]));
  const videoTrackIds = new Set(
    project.tracks.filter((track) => track.kind === 'video').map((track) => track.id),
  );
  const videoClips = project.clips.filter((clip) => videoTrackIds.has(clip.trackId));
  if (videoClips.length === 0) return null;

  for (const clip of videoClips) {
    const startSec = rationalTimeToSeconds(clip.startTime);
    const durSec = rationalTimeToSeconds(clip.durationTime);
    if (clipCoversTime(clip, playhead)) {
      return {
        clip,
        media: mediaById.get(clip.mediaId),
        offsetSeconds: Math.max(0, playheadSeconds - startSec),
        startSeconds: startSec,
        durationSeconds: durSec,
        sourceInSeconds: clip.sourceIn ? rationalTimeToSeconds(clip.sourceIn) : 0,
      };
    }
  }
  return null;
}

function clampVideoOffset(video: HTMLVideoElement, offsetSeconds: number): number {
  const clamped = Math.max(0, offsetSeconds);
  if (Number.isFinite(video.duration) && video.duration > 0) {
    return Math.min(clamped, Math.max(0, video.duration - 0.05));
  }
  return clamped;
}

/** Neutral-surround preview monitor with playable video, scrub bar, transport controls, and rational timecode. */
export function PreviewMonitor({
  project,
  playhead,
  projectDuration,
  isPlaying,
  zoom,
  seekVersion = 0,
  onTogglePlay,
  onStepFrames,
  onSeekTime,
  onJumpStart,
  onJumpEnd,
  onZoomChange,
  onPlaybackTick,
  onPlaybackStop,
  onVideoElementChange,
  onMutedChange,
}: PreviewMonitorProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const [muted, setMuted] = useState(false);
  // The source URL that last failed to load. A new URL (for example a fresh grant) clears it.
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null);
  const timecode = formatTimecode(playhead);
  const durationTimecode = formatTimecode(projectDuration);
  const playheadSeconds = Math.max(0, rationalTimeToSeconds(playhead));
  const durationSeconds = Math.max(0, rationalTimeToSeconds(projectDuration));
  const fpsNumerator = project?.fpsNumerator ?? 30000;
  const fpsDenominator = project?.fpsDenominator ?? 1001;
  const frameStep = fpsDenominator / fpsNumerator;
  const fpsLabel = project
    ? formatTimebaseLabel(project.fpsNumerator, project.fpsDenominator)
    : 'No timebase';

  const active = findActiveVideoAtPlayhead(project, playhead, playheadSeconds);
  const activePreviewUrl = active && !active.clip.missing ? active.media?.previewUrl : undefined;
  const mediaFailed = Boolean(activePreviewUrl && failedPreviewUrl === activePreviewUrl);
  const isVideoClip = Boolean(activePreviewUrl && !mediaFailed && active?.media?.kind === 'video');
  const activeClipStartSec = active?.startSeconds ?? 0;
  const activeClipDurSec = active?.durationSeconds ?? 0;
  const activeSourceInSec = active?.sourceInSeconds ?? 0;
  // Position inside the media file, not inside the clip: the media time the video element uses.
  const activeOffset = activeSourceInSec + (active?.offsetSeconds ?? 0);
  const activeClipId = active?.clip.id ?? null;
  const transportDisabled = !project || durationSeconds <= 0;

  const offsetRef = useRef(activeOffset);
  offsetRef.current = activeOffset;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const onPlaybackTickRef = useRef(onPlaybackTick);
  onPlaybackTickRef.current = onPlaybackTick;
  const onPlaybackStopRef = useRef(onPlaybackStop);
  onPlaybackStopRef.current = onPlaybackStop;

  useEffect(() => {
    onVideoElementChange?.(isVideoClip ? videoRef.current : null);
    return () => {
      onVideoElementChange?.(null);
    };
  }, [activePreviewUrl, isVideoClip, onVideoElementChange]);

  useEffect(() => {
    onMutedChange?.(muted);
  }, [muted, onMutedChange]);

  // Nothing can drive the playhead while the active clip's media is unavailable, so stop
  // playback rather than leave the transport showing "playing" with a frozen clock.
  useEffect(() => {
    if (isPlaying && mediaFailed) onPlaybackStopRef.current?.();
  }, [isPlaying, mediaFailed]);

  function handleMediaError() {
    if (activePreviewUrl) setFailedPreviewUrl(activePreviewUrl);
  }

  function playVideoElement(video: HTMLVideoElement) {
    void video.play().catch((err: unknown) => {
      if (err instanceof DOMException && err.name === 'NotAllowedError' && !mutedRef.current) {
        video.muted = true;
        setMuted(true);
        void video.play().catch(() => {});
      }
    });
  }

  function advanceToNextClipOrStop() {
    const nextSec = Math.min(durationSeconds, activeClipStartSec + activeClipDurSec + 0.001);
    if (nextSec >= durationSeconds) {
      onPlaybackTickRef.current?.(projectDuration);
      onPlaybackStopRef.current?.();
      return;
    }
    onPlaybackTickRef.current?.(
      secondsToRationalTime(nextSec, fpsNumerator, fpsDenominator, 'round'),
    );
  }

  function requestVideoSeek(video: HTMLVideoElement, rawOffset: number) {
    if (video.readyState < 1) return;
    const targetOffset = clampVideoOffset(video, rawOffset);
    if (Math.abs(video.currentTime - targetOffset) <= 0.015) return;
    if (video.seeking) {
      pendingSeekRef.current = targetOffset;
      return;
    }
    pendingSeekRef.current = null;
    try {
      video.currentTime = targetOffset;
    } catch {
      // Ignore seek before metadata loads.
    }
  }

  // Clear pending queued seek whenever switching source clips.
  useEffect(() => {
    pendingSeekRef.current = null;
  }, [activePreviewUrl]);

  // 1. Mount / Play-Pause effect: never depends on activeOffset so playback never micro-seeks.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activePreviewUrl || !isVideoClip) return;
    const targetOffset = clampVideoOffset(video, offsetRef.current);
    if (isPlaying) {
      if (video.readyState >= 1 && Math.abs(video.currentTime - targetOffset) > 0.1) {
        requestVideoSeek(video, targetOffset);
      }
      if (video.paused) {
        playVideoElement(video);
      }
    } else {
      video.pause();
    }
  }, [activePreviewUrl, isVideoClip, isPlaying]);

  // 1b. Moving to another clip of the same file keeps the same video element. If that clip does
  // not continue exactly where the last one stopped (after a trim, or out of order), seek to it.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activePreviewUrl || !isVideoClip || !isPlaying) return;
    if (video.readyState >= 1 && Math.abs(video.currentTime - offsetRef.current) > 0.1) {
      requestVideoSeek(video, offsetRef.current);
    }
  }, [activeClipId]);

  // 2. Explicit user seek effect (scrub, step, jump, ruler click, keyboard seek).
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activePreviewUrl || !isVideoClip || seekVersion === 0) return;
    requestVideoSeek(video, offsetRef.current);
  }, [seekVersion, activePreviewUrl, isVideoClip]);

  // 3. Paused scrub sync so timeline stays locked to exact playhead when paused.
  useEffect(() => {
    if (isPlaying) return;
    const video = videoRef.current;
    if (!video || !activePreviewUrl || !isVideoClip) return;
    requestVideoSeek(video, activeOffset);
  }, [isPlaying, activeOffset, activePreviewUrl, isVideoClip]);

  // 4. Master-clock rAF loop: while playing a video clip, drive timeline playhead from video.currentTime.
  useEffect(() => {
    if (!isPlaying || !activePreviewUrl || !isVideoClip) return undefined;
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return undefined;
    }

    let rafId = 0;

    function tick() {
      const video = videoRef.current;
      if (!video) return;

      if (
        video.ended ||
        (activeClipDurSec > 0 && video.currentTime >= activeSourceInSec + activeClipDurSec - 0.02)
      ) {
        advanceToNextClipOrStop();
        return;
      }

      if (!video.paused && !video.seeking && video.readyState >= 2) {
        const timelineSec = Math.min(
          durationSeconds,
          Math.max(0, activeClipStartSec + (video.currentTime - activeSourceInSec)),
        );
        const nextTime = secondsToRationalTime(timelineSec, fpsNumerator, fpsDenominator, 'round');
        onPlaybackTickRef.current?.(nextTime);
      }

      rafId = window.requestAnimationFrame(tick);
    }

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    isPlaying,
    activePreviewUrl,
    isVideoClip,
    activeClipStartSec,
    activeClipDurSec,
    activeSourceInSec,
    durationSeconds,
    fpsNumerator,
    fpsDenominator,
    projectDuration,
  ]);

  return (
    <section className="kator-preview-region" aria-label="Preview monitor">
      <div
        className={`kator-preview-viewport ${zoom === '100%' || zoom === '200%' ? 'kator-preview-viewport--scrollable' : ''}`.trim()}
        tabIndex={-1}
      >
        <div className={`kator-preview-stage ${ZOOM_CLASS_MAP[zoom]}`.trim()}>
          {!project ? (
            <>
              <StatusBadge tone="neutral" label="Inactive" />
              <span className="kator-muted">Preview inactive — no project loaded.</span>
            </>
          ) : mediaFailed && active ? (
            <>
              <StatusBadge
                tone="danger"
                icon={<AlertTriangleIcon size={12} />}
                label="Media unavailable"
              />
              <strong>{active.clip.label}</strong>
              <span className="kator-muted" role="status">
                Kator could not load this clip's media. It retries automatically; if this persists,
                check that the original file is still available.
              </span>
              <span className="kator-mono">
                {timecode} · {fpsLabel}
              </span>
            </>
          ) : activePreviewUrl && active?.media?.kind === 'image' ? (
            <img
              src={activePreviewUrl}
              alt={active.clip.label}
              className="kator-preview-video"
              onError={handleMediaError}
            />
          ) : activePreviewUrl ? (
            <video
              key={activePreviewUrl}
              ref={videoRef}
              src={activePreviewUrl}
              poster={active?.media?.thumbnailUrl}
              muted={muted}
              playsInline
              preload="auto"
              className="kator-preview-video"
              onLoadedMetadata={(event) => {
                const video = event.currentTarget;
                const targetOffset = clampVideoOffset(video, offsetRef.current);
                if (Math.abs(video.currentTime - targetOffset) > 0.05) {
                  try {
                    video.currentTime = targetOffset;
                  } catch {
                    // Ignore seek error.
                  }
                }
                if (isPlaying && video.paused) {
                  playVideoElement(video);
                }
              }}
              onSeeked={(event) => {
                const video = event.currentTarget;
                const queued = pendingSeekRef.current;
                if (queued !== null) {
                  pendingSeekRef.current = null;
                  if (Math.abs(video.currentTime - queued) > 0.015) {
                    try {
                      video.currentTime = queued;
                    } catch {
                      // Ignore seek error.
                    }
                  }
                }
              }}
              onEnded={() => {
                if (isPlaying) {
                  advanceToNextClipOrStop();
                }
              }}
              onError={handleMediaError}
            />
          ) : active?.clip.missing ? (
            <>
              <StatusBadge
                tone="danger"
                icon={<AlertTriangleIcon size={12} />}
                label="Missing media"
              />
              <strong>{active.clip.label}</strong>
              <span className="kator-mono">
                {timecode} · {fpsLabel}
              </span>
            </>
          ) : (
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
          )}
        </div>
      </div>

      <div className="kator-preview-controls">
        <div className="kator-preview-scrub-row">
          <div className="kator-preview-scrub-row__left">
            <span className="kator-mono kator-preview-timecode" aria-label="Playhead timecode">
              {timecode}
            </span>
            <Select
              id="kator-preview-zoom"
              ariaLabel="Preview zoom"
              size="sm"
              placement="top"
              value={zoom}
              options={ZOOM_OPTIONS}
              onChange={onZoomChange}
            />
          </div>

          <input
            type="range"
            className="kator-scrub-slider"
            aria-label="Scrub playhead"
            min={0}
            max={durationSeconds > 0 ? durationSeconds : 1}
            step={frameStep}
            value={durationSeconds > 0 ? Math.min(playheadSeconds, durationSeconds) : 0}
            disabled={!project || durationSeconds <= 0}
            style={
              {
                '--kator-slider-pct': `${durationSeconds > 0 ? Math.min(100, Math.max(0, (playheadSeconds / durationSeconds) * 100)) : 0}%`,
              } as CSSProperties
            }
            onChange={(event) => {
              const seconds = Number(event.target.value);
              if (!Number.isFinite(seconds)) return;
              onSeekTime(secondsToRationalTime(seconds, fpsNumerator, fpsDenominator, 'round'));
            }}
          />

          <span className="kator-mono kator-muted" aria-label="Sequence duration">
            {durationTimecode}
          </span>
        </div>

        <div className="kator-preview-transport" role="toolbar" aria-label="Preview transport">
          <div className="kator-preview-transport__spacer">
            <span className="kator-muted">{fpsLabel}</span>
          </div>

          <div className="kator-preview-transport__group">
            <Button
              size="sm"
              variant="ghost"
              disabled={transportDisabled}
              aria-label="Jump to start"
              title="Jump to start (Home)"
              onClick={onJumpStart}
            >
              <SkipBackIcon size={16} />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={transportDisabled}
              aria-label="Step backward one frame"
              title="Step backward 1 frame (ArrowLeft)"
              onClick={() => onStepFrames(-1)}
            >
              <StepBackIcon size={16} />
            </Button>
            <Button
              size="sm"
              variant={isPlaying ? 'primary' : 'secondary'}
              disabled={transportDisabled}
              aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
              title="Play/Pause (Space)"
              onClick={onTogglePlay}
            >
              {isPlaying ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
              <span>{isPlaying ? 'Pause' : 'Play'}</span>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={transportDisabled}
              aria-label="Step forward one frame"
              title="Step forward 1 frame (ArrowRight)"
              onClick={() => onStepFrames(1)}
            >
              <StepForwardIcon size={16} />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={transportDisabled}
              aria-label="Jump to end"
              title="Jump to end (End)"
              onClick={onJumpEnd}
            >
              <SkipForwardIcon size={16} />
            </Button>
          </div>

          <div className="kator-preview-transport__spacer kator-preview-transport__spacer--right">
            <Button
              size="sm"
              variant="ghost"
              disabled={transportDisabled}
              aria-label={muted ? 'Unmute preview audio' : 'Mute preview audio'}
              title={muted ? 'Unmute preview audio' : 'Mute preview audio'}
              onClick={() => setMuted((prev) => !prev)}
            >
              {muted ? <VolumeXIcon size={16} /> : <VolumeIcon size={16} />}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
