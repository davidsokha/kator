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
import { resumeSharedAudioContext } from './AudioLevelMeter.js';
import {
  ContactSheetCache,
  deriveContactSheetUrl,
  deriveProxyUrl,
  resolveContactSheetTile,
  type ContactSheetDescriptor,
} from './contact-sheet.js';
import {
  PreviewSeekScheduler,
  teardownMediaElement,
  type SeekIntent,
} from './preview-seek-scheduler.js';
import {
  formatTimebaseLabel,
  formatTimecode,
  type MediaItemView,
  type PreviewZoomMode,
  type TimelineClipView,
  type WorkspaceProjectView,
  clipCoversTime,
  stageOf,
} from './workspace-store.js';

export interface PreviewMonitorProps {
  readonly project: WorkspaceProjectView | null;
  readonly playhead: RationalTime;
  readonly projectDuration: RationalTime;
  readonly isPlaying: boolean;
  readonly zoom: PreviewZoomMode;
  readonly seekVersion?: number | undefined;
  readonly seekIntent?: SeekIntent | undefined;
  /** Low-spec profile (default true in Phase 0): disables speculative preload and uses metadata preload. */
  readonly lowSpecProfile?: boolean | undefined;
  readonly onTogglePlay: () => void;
  readonly onStepFrames: (frames: number) => void;
  readonly onSeekTime: (time: RationalTime) => void;
  readonly onJumpStart: () => void;
  readonly onJumpEnd: () => void;
  readonly onZoomChange: (zoom: PreviewZoomMode) => void;
  readonly onPlaybackTick?: ((time: RationalTime) => void) | undefined;
  readonly onPlaybackStop?: (() => void) | undefined;
  readonly onVideoElementChange?: ((element: HTMLVideoElement | null) => void) | undefined;
  readonly onAudioElementChange?: ((element: HTMLAudioElement | null) => void) | undefined;
  readonly onMutedChange?: ((muted: boolean) => void) | undefined;
}

const ZOOM_OPTIONS: readonly SelectOption<PreviewZoomMode>[] = [
  { value: 'fit', label: 'Fit' },
  { value: '25%', label: '25%' },
  { value: '50%', label: '50%' },
  { value: '100%', label: '100% (actual size)' },
  { value: '200%', label: '200%' },
];

/** Stage pixels per screen pixel for each fixed zoom; Fit sizes to the monitor instead. */
const ZOOM_SCALE: Record<Exclude<PreviewZoomMode, 'fit'>, number> = {
  '25%': 0.25,
  '50%': 0.5,
  '100%': 1,
  '200%': 2,
};

function findActiveClipOnTrackKind(
  project: WorkspaceProjectView | null,
  playhead: RationalTime,
  playheadSeconds: number,
  trackKind: 'video' | 'audio',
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
  const trackIds = new Set(
    project.tracks.filter((track) => track.kind === trackKind).map((track) => track.id),
  );
  const matchingClips = project.clips.filter((clip) => trackIds.has(clip.trackId));
  if (matchingClips.length === 0) return null;

  for (const clip of matchingClips) {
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

function clampMediaOffset(mediaEl: HTMLMediaElement, offsetSeconds: number): number {
  const clamped = Math.max(0, offsetSeconds);
  if (Number.isFinite(mediaEl.duration) && mediaEl.duration > 0) {
    return Math.min(clamped, Math.max(0, mediaEl.duration - 0.05));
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
  seekIntent = 'commit',
  lowSpecProfile = true,
  onTogglePlay,
  onStepFrames,
  onSeekTime,
  onJumpStart,
  onJumpEnd,
  onZoomChange,
  onPlaybackTick,
  onPlaybackStop,
  onVideoElementChange,
  onAudioElementChange,
  onMutedChange,
}: PreviewMonitorProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastSeekVersionRef = useRef(seekVersion);
  const lastAudioSeekVersionRef = useRef(seekVersion);
  const seekSchedulerRef = useRef<PreviewSeekScheduler | null>(null);
  if (seekSchedulerRef.current === null) {
    seekSchedulerRef.current = new PreviewSeekScheduler();
  }
  const seekScheduler = seekSchedulerRef.current;
  const contactSheetCacheRef = useRef<ContactSheetCache | null>(null);
  if (contactSheetCacheRef.current === null) {
    contactSheetCacheRef.current = new ContactSheetCache(8);
  }
  const contactSheetCache = contactSheetCacheRef.current;
  const [muted, setMuted] = useState(false);
  // The source URL that last failed to load. A new URL (for example a fresh grant) clears it.
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null);
  // Track proxy URLs that failed (e.g. unsupported VFR or 503) so we fall back cleanly to original.
  const [failedProxyUrls, setFailedProxyUrls] = useState<ReadonlySet<string>>(() => new Set());
  const [activeContactSheet, setActiveContactSheet] = useState<ContactSheetDescriptor | null>(null);
  const timecode = formatTimecode(playhead);
  const durationTimecode = formatTimecode(projectDuration);
  const playheadSeconds = Math.max(0, rationalTimeToSeconds(playhead));
  const durationSeconds = Math.max(0, rationalTimeToSeconds(projectDuration));
  const stage = stageOf(project);
  const fpsNumerator = project?.fpsNumerator ?? 30000;
  const fpsDenominator = project?.fpsDenominator ?? 1001;
  const frameStep = fpsDenominator / fpsNumerator;
  const fpsLabel = project
    ? formatTimebaseLabel(project.fpsNumerator, project.fpsDenominator)
    : 'No timebase';

  const active = findActiveClipOnTrackKind(project, playhead, playheadSeconds, 'video');
  const activeOriginalUrl = active && !active.clip.missing ? active.media?.previewUrl : undefined;
  const candidateProxyUrl =
    lowSpecProfile && active?.media?.kind === 'video'
      ? deriveProxyUrl(activeOriginalUrl)
      : undefined;
  const usingProxy = Boolean(candidateProxyUrl && !failedProxyUrls.has(candidateProxyUrl));
  const activePreviewUrl = usingProxy ? candidateProxyUrl : activeOriginalUrl;
  const mediaFailed = Boolean(activePreviewUrl && failedPreviewUrl === activePreviewUrl);
  const isVideoClip = Boolean(activePreviewUrl && !mediaFailed && active?.media?.kind === 'video');
  const activeClipStartSec = active?.startSeconds ?? 0;
  const activeClipDurSec = active?.durationSeconds ?? 0;
  const activeSourceInSec = active?.sourceInSeconds ?? 0;
  // Position inside the media file, not inside the clip: the media time the video element uses.
  const activeOffset = activeSourceInSec + (active?.offsetSeconds ?? 0);
  const activeClipId = active?.clip.id ?? null;
  // Warm only the next video when not on the low-spec profile, using the same scoped media grant.
  // On the low-spec profile (Gate 6 / PERF-02), speculative next-clip preloading is disabled.
  const nextVideoUrl = lowSpecProfile
    ? undefined
    : project?.clips
        .filter((clip) => {
          const track = project.tracks.find((item) => item.id === clip.trackId);
          return (
            track?.kind === 'video' &&
            !clip.missing &&
            rationalTimeToSeconds(clip.startTime) > activeClipStartSec
          );
        })
        .sort((a, b) => rationalTimeToSeconds(a.startTime) - rationalTimeToSeconds(b.startTime))
        .map((clip) => project.media.find((media) => media.id === clip.mediaId))
        .find((media) => media?.kind === 'video' && media.previewUrl !== activePreviewUrl)
        ?.previewUrl;

  const trackOf = (trackId: string | undefined) =>
    project?.tracks.find((track) => track.id === trackId);
  const activeTrack = trackOf(active?.clip.trackId);
  // A hidden track keeps playing, so timing and its sound carry on; only the picture is hidden.
  const pictureHidden = Boolean(activeTrack?.hidden);
  const videoMuted = muted || Boolean(activeTrack?.muted);

  const activeAudio = findActiveClipOnTrackKind(project, playhead, playheadSeconds, 'audio');
  const audioMuted = muted || Boolean(trackOf(activeAudio?.clip.trackId)?.muted);
  const activeAudioUrl =
    activeAudio && !activeAudio.clip.missing ? activeAudio.media?.previewUrl : undefined;
  const isAudioClip = Boolean(
    activeAudioUrl && failedPreviewUrl !== activeAudioUrl && activeAudio?.media?.kind === 'audio',
  );
  const activeAudioOffset = (activeAudio?.sourceInSeconds ?? 0) + (activeAudio?.offsetSeconds ?? 0);
  const activeAudioId = activeAudio?.clip.id ?? null;
  const transportDisabled = !project || durationSeconds <= 0;

  const offsetRef = useRef(activeOffset);
  offsetRef.current = activeOffset;
  const audioOffsetRef = useRef(activeAudioOffset);
  audioOffsetRef.current = activeAudioOffset;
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
    onAudioElementChange?.(isAudioClip ? audioRef.current : null);
    return () => {
      onAudioElementChange?.(null);
    };
  }, [activeAudioUrl, isAudioClip, onAudioElementChange]);

  useEffect(() => {
    onMutedChange?.(muted);
  }, [muted, onMutedChange]);

  // Nothing can drive the playhead while the active clip's media is unavailable, so stop
  // playback rather than leave the transport showing "playing" with a frozen clock.
  useEffect(() => {
    if (isPlaying && mediaFailed) onPlaybackStopRef.current?.();
  }, [isPlaying, mediaFailed]);

  function handleMediaError() {
    seekScheduler.onError();
    if (usingProxy && candidateProxyUrl) {
      // Controlled fallback to original media when proxy is unavailable or refused (e.g. VFR).
      setFailedProxyUrls((prev) => {
        if (prev.has(candidateProxyUrl)) return prev;
        const next = new Set(prev);
        next.add(candidateProxyUrl);
        return next;
      });
      return;
    }
    if (activePreviewUrl) setFailedPreviewUrl(activePreviewUrl);
  }

  function playMediaElement(mediaEl: HTMLMediaElement) {
    resumeSharedAudioContext();
    void mediaEl.play().catch((err: unknown) => {
      if (err instanceof DOMException && err.name === 'NotAllowedError' && !mutedRef.current) {
        mediaEl.muted = true;
        setMuted(true);
        void mediaEl.play().catch(() => {});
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

  function requestVideoSeek(
    video: HTMLVideoElement,
    rawOffset: number,
    intent: SeekIntent = 'commit',
  ) {
    seekScheduler.requestSeek(video, rawOffset, { intent });
  }

  // Lazily load bounded contact-sheet metadata for the active video asset on low profile.
  const activeMediaId = active?.media?.id;
  useEffect(() => {
    if (
      !lowSpecProfile ||
      !activeMediaId ||
      !activeOriginalUrl ||
      active?.media?.kind !== 'video'
    ) {
      setActiveContactSheet(null);
      return undefined;
    }
    const cached = contactSheetCache.get(activeMediaId);
    if (cached) {
      setActiveContactSheet(cached);
      return undefined;
    }
    const metaUrl = deriveContactSheetUrl(activeOriginalUrl, true);
    const imageUrl = deriveContactSheetUrl(activeOriginalUrl, false);
    if (!metaUrl || !imageUrl || typeof fetch !== 'function') {
      setActiveContactSheet(null);
      return undefined;
    }
    let cancelled = false;
    void fetch(metaUrl)
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as {
          intervalSeconds?: number;
          cols?: number;
          rows?: number;
          tileWidth?: number;
          tileHeight?: number;
          frameCount?: number;
        };
      })
      .then((meta) => {
        if (cancelled || !meta || !meta.cols || !meta.rows || !meta.tileWidth || !meta.tileHeight) {
          return;
        }
        const descriptor: ContactSheetDescriptor = {
          assetId: activeMediaId,
          imageUrl,
          intervalSeconds: meta.intervalSeconds ?? 1,
          cols: meta.cols,
          rows: meta.rows,
          tileWidth: meta.tileWidth,
          tileHeight: meta.tileHeight,
          frameCount: meta.frameCount ?? meta.cols * meta.rows,
        };
        contactSheetCache.set(descriptor);
        setActiveContactSheet(descriptor);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lowSpecProfile, activeMediaId, activeOriginalUrl, active?.media?.kind, contactSheetCache]);

  const scrubTile =
    lowSpecProfile &&
    seekIntent === 'scrub' &&
    !isPlaying &&
    activeContactSheet &&
    activeContactSheet.assetId === activeMediaId
      ? resolveContactSheetTile(activeContactSheet, activeOffset)
      : null;

  // Coordinate source generation and explicit media teardown strictly inside useEffect
  // so render-time setSource() is never invalidated by the previous effect's cleanup.
  useEffect(() => {
    seekScheduler.setSource(activePreviewUrl);
    const video = videoRef.current;
    return () => {
      seekScheduler.invalidate();
      teardownMediaElement(video);
    };
  }, [activePreviewUrl, seekScheduler]);

  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      teardownMediaElement(audio);
    };
  }, [activeAudioUrl]);

  // 1. Mount / Play-Pause effect: never depends on activeOffset so playback never micro-seeks.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activePreviewUrl || !isVideoClip) return;
    const targetOffset = clampMediaOffset(video, offsetRef.current);
    if (isPlaying) {
      if (video.readyState >= 1 && Math.abs(video.currentTime - targetOffset) > 0.1) {
        requestVideoSeek(video, targetOffset);
      }
      if (video.paused) {
        playMediaElement(video);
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

  // 1c. Sync active audio-track clip (<audio>) Play/Pause without depending on activeAudioOffset.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !activeAudioUrl || !isAudioClip) return;
    const targetOffset = clampMediaOffset(audio, audioOffsetRef.current);
    if (isPlaying) {
      if (audio.readyState >= 1 && Math.abs(audio.currentTime - targetOffset) > 0.15) {
        try {
          audio.currentTime = targetOffset;
        } catch {
          // Ignore seek before metadata loads.
        }
      }
      if (audio.paused) {
        playMediaElement(audio);
      }
    } else {
      audio.pause();
    }
  }, [activeAudioUrl, isAudioClip, isPlaying]);

  // 1d. Re-align <audio> when moving between trimmed clips referencing the same audio asset.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !activeAudioUrl || !isAudioClip || !isPlaying) return;
    const targetOffset = clampMediaOffset(audio, audioOffsetRef.current);
    if (audio.readyState >= 1 && Math.abs(audio.currentTime - targetOffset) > 0.15) {
      try {
        audio.currentTime = targetOffset;
      } catch {
        // Ignore seek error.
      }
    }
  }, [activeAudioId]);

  // 2. Unified video seek effect (explicit user seeks + paused scrub sync).
  // Uses explicit SeekIntent ('scrub' vs 'commit') rather than inferring from seekVersion:
  // - While playing, only explicit seekVersion changes seek (never playback-clock ticks).
  // - While paused, 'scrub' uses the 15 Hz drag cadence; 'commit' flushes immediately.
  useEffect(() => {
    const isExplicitSeek = seekVersion !== lastSeekVersionRef.current;
    lastSeekVersionRef.current = seekVersion;
    const video = videoRef.current;
    if (!video || !activePreviewUrl || !isVideoClip) return;
    if (isPlaying && !isExplicitSeek) return;
    const intent: SeekIntent = isExplicitSeek ? seekIntent : 'scrub';
    requestVideoSeek(video, isExplicitSeek ? offsetRef.current : activeOffset, intent);
  }, [isPlaying, activeOffset, seekVersion, seekIntent, activePreviewUrl, isVideoClip]);

  // 2b. Unified audio seek effect: skips direct currentTime writes during 'scrub' drag
  // and during normal playback ticks (only seeks on explicit commit or paused settled state).
  useEffect(() => {
    const isExplicitSeek = seekVersion !== lastAudioSeekVersionRef.current;
    lastAudioSeekVersionRef.current = seekVersion;
    const audio = audioRef.current;
    if (!audio || !activeAudioUrl || !isAudioClip) return;
    if (seekIntent === 'scrub') return;
    if (isPlaying && !isExplicitSeek) return;
    if (audio.readyState >= 1) {
      const targetOffset = clampMediaOffset(
        audio,
        isExplicitSeek ? audioOffsetRef.current : activeAudioOffset,
      );
      if (Math.abs(audio.currentTime - targetOffset) > 0.05) {
        try {
          audio.currentTime = targetOffset;
        } catch {
          // Ignore seek error.
        }
      }
    }
  }, [isPlaying, activeAudioOffset, seekVersion, seekIntent, activeAudioUrl, isAudioClip]);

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
      {nextVideoUrl ? (
        <video
          key={nextVideoUrl}
          data-preview-preload="next"
          src={nextVideoUrl}
          crossOrigin="anonymous"
          preload="auto"
          muted
          playsInline
          hidden
          aria-hidden="true"
        />
      ) : null}
      <div
        className={`kator-preview-viewport ${zoom === 'fit' ? '' : 'kator-preview-viewport--scrollable'}`.trim()}
        tabIndex={-1}
      >
        <div
          className={`kator-preview-stage ${zoom === 'fit' ? '' : 'kator-preview-stage--fixed'}`.trim()}
          style={
            {
              '--kator-stage-ratio': String(stage.width / stage.height),
              '--kator-stage-aspect': `${String(stage.width)} / ${String(stage.height)}`,
              '--kator-stage-px':
                zoom === 'fit' ? undefined : `${String(stage.width * ZOOM_SCALE[zoom])}px`,
            } as CSSProperties
          }
          data-stage={`${String(stage.width)}x${String(stage.height)}`}
        >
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
              data-hidden={pictureHidden ? 'true' : undefined}
              onError={handleMediaError}
            />
          ) : activePreviewUrl ? (
            <video
              key={activePreviewUrl}
              ref={videoRef}
              src={activePreviewUrl}
              crossOrigin="anonymous"
              poster={active?.media?.thumbnailUrl}
              muted={videoMuted}
              data-hidden={pictureHidden ? 'true' : undefined}
              playsInline
              preload={lowSpecProfile ? 'metadata' : 'auto'}
              className="kator-preview-video"
              onPlay={resumeSharedAudioContext}
              onLoadedMetadata={(event) => {
                const video = event.currentTarget;
                if (video !== videoRef.current) return;
                seekScheduler.onLoadedMetadata(video, offsetRef.current, seekScheduler.generation);
                if (isPlaying && video.paused) {
                  playMediaElement(video);
                }
              }}
              onSeeked={(event) => {
                if (event.currentTarget !== videoRef.current) return;
                seekScheduler.onSeeked(event.currentTarget, seekScheduler.generation);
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
          {scrubTile && activeContactSheet ? (
            <div
              data-contact-sheet-overlay="true"
              aria-label="Approximate scrub preview"
              style={{
                position: 'absolute',
                inset: 0,
                pointerEvents: 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: 'rgba(0, 0, 0, 0.85)',
              }}
            >
              <div
                style={{
                  width: `${String(scrubTile.tileWidth)}px`,
                  height: `${String(scrubTile.tileHeight)}px`,
                  backgroundImage: `url("${activeContactSheet.imageUrl}")`,
                  backgroundPosition: `-${String(scrubTile.offsetX)}px -${String(scrubTile.offsetY)}px`,
                  backgroundSize: `${String(scrubTile.sheetWidth)}px ${String(scrubTile.sheetHeight)}px`,
                  backgroundRepeat: 'no-repeat',
                  transform: 'scale(2)',
                }}
              />
            </div>
          ) : null}
          {activeAudioUrl && isAudioClip ? (
            <audio
              key={activeAudioUrl}
              ref={audioRef}
              src={activeAudioUrl}
              crossOrigin="anonymous"
              muted={audioMuted}
              preload={lowSpecProfile ? 'metadata' : 'auto'}
              onPlay={resumeSharedAudioContext}
              onLoadedMetadata={(event) => {
                const audio = event.currentTarget;
                const targetOffset = clampMediaOffset(audio, audioOffsetRef.current);
                if (Math.abs(audio.currentTime - targetOffset) > 0.05) {
                  try {
                    audio.currentTime = targetOffset;
                  } catch {
                    // Ignore seek error.
                  }
                }
                if (isPlaying && audio.paused) {
                  playMediaElement(audio);
                }
              }}
            />
          ) : null}
        </div>
      </div>

      <div className="kator-preview-controls">
        <div className="kator-preview-scrub-row">
          <span className="kator-mono kator-preview-timecode" aria-label="Playhead timecode">
            {timecode}
          </span>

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
            <Select
              id="kator-preview-zoom"
              ariaLabel="Preview zoom"
              size="sm"
              placement="top"
              value={zoom}
              options={ZOOM_OPTIONS}
              onChange={onZoomChange}
            />
            <span className="kator-mono kator-muted">{fpsLabel}</span>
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
              variant="secondary"
              className="kator-preview-play"
              disabled={transportDisabled}
              aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
              aria-pressed={isPlaying}
              title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
              onClick={onTogglePlay}
            >
              {isPlaying ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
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
